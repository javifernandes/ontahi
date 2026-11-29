import { isDeepStrictEqual } from 'node:util';

import { Effect } from 'effect';
import { describe, expect, it } from 'vitest';

import { createInMemoryDataGraphStorage, field } from '../../data-graph/index.js';
import { createInMemoryReplicatedCollectionStorage } from '../../model/replication/collection-observer.js';

import {
  createReplicatedEntitySourceRunner,
  orderReplicatedEntityPublications,
  prepareReplicatedEntityPublication,
  readReplicatedEntityDependencies,
} from './replicated-entity.js';

import { entity, layer, ontahi } from './index.js';

describe('orderReplicatedEntityPublications', () => {
  it('orders prepared publications from declared dependencies and allows external inputs', () => {
    const fields = { id: field.id() };
    const observe = (rows: readonly { id: string }[]) => rows;
    const PullRequest = entity({ name: 'PullRequest', fields, replicated: { source: observe } });
    const Plan = entity({ name: 'Plan', fields });
    const Binding = entity({
      name: 'Binding',
      fields,
      replicated: { from: () => [PullRequest, Plan], derive: observe },
    });
    const Annotation = entity({
      name: 'Annotation',
      fields,
      replicated: { from: () => [Binding], derive: observe },
    });
    const input = {
      observed: [{ id: 'new' }],
      current: [],
      equals: () => true,
      scopeOf: () => 'all',
      completeScopes: new Map(),
    };
    const binding = prepareReplicatedEntityPublication(Binding, input);
    const pullRequest = prepareReplicatedEntityPublication(PullRequest, input);
    const annotation = prepareReplicatedEntityPublication(Annotation, input);

    expect(orderReplicatedEntityPublications([annotation, binding, pullRequest])).toEqual([
      pullRequest,
      binding,
      annotation,
    ]);
  });

  it('rejects ambiguous publications for the same Entity', () => {
    const publication = { entityName: 'Binding', dependencies: [] };
    expect(() => orderReplicatedEntityPublications([publication, publication])).toThrow(
      'Duplicate publication for Entity Binding.',
    );
  });

  it('reports the path when dependencies contain a cycle', () => {
    expect(() =>
      orderReplicatedEntityPublications([
        { entityName: 'Binding', dependencies: ['Annotation'] },
        { entityName: 'Annotation', dependencies: ['Binding'] },
      ]),
    ).toThrow('Binding -> Annotation -> Binding');
  });
});

describe('readReplicatedEntityDependencies', () => {
  const binding = {
    name: 'Binding',
    replicated: { from: () => [{ name: 'PullRequest' }, { name: 'Plan' }] },
  };

  it('selects the declared inputs and sees a Plan revision change with the same PR revision', () => {
    const observed = new Map([
      ['Unrelated', 'ignored'],
      ['Plan', 'old-path'],
      ['PullRequest', 'github-cursor'],
    ]);
    expect(readReplicatedEntityDependencies(binding, observed)).toEqual([
      ['PullRequest', 'github-cursor'],
      ['Plan', 'old-path'],
    ]);
    observed.set('Plan', 'new-path');
    expect(readReplicatedEntityDependencies(binding, observed)).toEqual([
      ['PullRequest', 'github-cursor'],
      ['Plan', 'new-path'],
    ]);
  });

  it('fails visibly when the host omits a declared input', () => {
    expect(() =>
      readReplicatedEntityDependencies(binding, new Map([['PullRequest', 'github-cursor']])),
    ).toThrow('Missing observed dependency Plan for replicated Entity Binding.');
  });
});

describe('replicated Entity lifecycle', () => {
  it('executes create, update, and delete as ordinary commands inside the application transaction', async () => {
    const Reference = entity({
      name: 'Reference',
      fields: { id: field.id(), title: field.string(), note: field.nullable(field.string()) },
      replicated: {
        source: (rows: readonly { id: string; title: string; note?: string | null }[]) => rows,
      },
    });
    const current = [
      { id: 'removed', title: 'Gone' },
      { id: 'updated', title: 'After', note: 'old note' },
    ];
    const observed = [
      { id: 'created', title: 'New' },
      { id: 'updated', title: 'After' },
    ];
    const base = createInMemoryDataGraphStorage({ dataset: { Reference: current } });
    const app = ontahi({
      entities: [Reference],
      storage: {
        ...base,
        createRuntime: () => {
          const runtime = base.createRuntime();
          return Object.assign(runtime, {
            transaction: <TValue, TError, TRequirements>(
              work: (
                scope: ReturnType<typeof base.createRuntime>,
              ) => Effect.Effect<TValue, TError, TRequirements>,
            ) => work(base.createRuntime()),
          });
        },
      },
    });
    const publication = prepareReplicatedEntityPublication(Reference, {
      current,
      observed,
      equals: isDeepStrictEqual,
      scopeOf: () => 'all',
      completeScopes: new Map([['all', () => true]]),
    });
    const publish = layer('tests.replication.publication', {
      concerns: [app.app.graph.withRuntime()],
    }).effect('publish', () =>
      app.app.graph.transaction(publication.remove.pipe(Effect.zipRight(publication.put))),
    );
    await publish();
    expect(app.storage.dataset.Reference).toHaveLength(observed.length);
    expect(app.storage.dataset.Reference).toEqual(
      expect.arrayContaining(observed.map(row => ({ ...row, note: null }))),
    );
    const replay = prepareReplicatedEntityPublication(Reference, {
      current: [
        { id: 'created', title: 'New', note: null },
        { id: 'updated', title: 'After' },
      ],
      observed,
      equals: isDeepStrictEqual,
      scopeOf: () => 'all',
      completeScopes: new Map([['all', () => true]]),
    });
    expect(replay.diff.puts).toEqual([]);
  });
});

it('rejects omission of a stored optional non-nullable field', () => {
  const Reference = entity({
    name: 'NoteReference',
    fields: { id: field.id(), note: field.optional(field.string()) },
    replicated: { source: (rows: readonly { id: string; note?: string }[]) => rows },
  });
  expect(() =>
    prepareReplicatedEntityPublication(Reference, {
      current: [{ id: 'reference', note: 'stored' }],
      observed: [{ id: 'reference' }],
      equals: isDeepStrictEqual,
      scopeOf: () => 'all',
      completeScopes: new Map(),
    }),
  ).toThrow('Replicated Entity NoteReference cannot clear non-nullable field note.');
});

describe('createReplicatedEntitySourceRunner', () => {
  it('bootstraps from the declaration and resumes through the same active Entity storage', async () => {
    const modes: string[] = [];
    const declared = entity({
      name: 'Issue',
      fields: { id: field.id(), title: field.string() },
      replicated: {
        source: {
          project: (records: readonly { id: string }[]) =>
            records.map(({ id }) => ({ id, title: 'Projected issue' })),
          collection: (repository: string) => ({
            collectionId: repository,
            observer: {
              observe: async (frontier: string | null, mode: string) => {
                modes.push(mode);
                return {
                  changes:
                    frontier && mode !== 'validation'
                      ? []
                      : [{ kind: 'put' as const, id: 'issue', record: { id: 'issue' } }],
                  targetFrontier: 'r1',
                  fetched: frontier ? 0 : 1,
                  completeness: 'complete' as const,
                  diagnostics: [],
                };
              },
            },
          }),
        },
      },
    });
    const activeStorage = createInMemoryDataGraphStorage({ dataset: {} });
    const first = createReplicatedEntitySourceRunner(declared, 'repo', { activeStorage });
    await expect(first.run()).resolves.toMatchObject({
      status: 'accepted',
      metrics: { changed: 1 },
    });
    const snapshot = await first.current();
    expect(snapshot).not.toBeNull();
    const publication = prepareReplicatedEntityPublication(declared, {
      observed: snapshot!.records.map(({ record }) => record),
      current: [],
      equals: isDeepStrictEqual,
      scopeOf: () => 'all',
      completeScopes: new Map(),
    });
    expect(publication.diff.puts).toEqual([{ id: 'issue', title: 'Projected issue' }]);
    const resumed = createReplicatedEntitySourceRunner(declared, 'repo', { activeStorage });
    await expect(resumed.run()).resolves.toMatchObject({
      status: 'accepted',
      metrics: { reused: 1 },
    });
    await expect(resumed.run('validation')).resolves.toMatchObject({ status: 'validated' });
    expect(modes).toEqual(['bootstrap', 'incremental', 'validation']);
    const isolated = createReplicatedEntitySourceRunner(declared, 'repo', {
      activeStorage,
      storage: createInMemoryReplicatedCollectionStorage(),
    });
    await expect(isolated.current()).resolves.toBeNull();
    await expect(resumed.current()).resolves.toMatchObject({ frontier: 'r1' });
  });
});
