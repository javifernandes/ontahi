import {
  createEntityRef,
  createGraphReadDispatcher,
  createRemoteDataGraphRuntime,
  toGraphReadRequestV2,
  type DataGraphDefaultStorage,
  type GraphReadPolicy,
  createInMemoryDataGraphRuntime,
  Selection,
  type RelationshipFact,
} from '@ontahi/core';
import { ontahi } from '@ontahi/core/runtime/server';
import { Effect, Stream } from 'effect';
import { expect, it, vi } from 'vitest';

import type { contextualGraph } from './relation-image.test-support.js';

export const relationImageReadConformance = ({
  graph,
  createStorage,
  watchStatements,
}: {
  graph: ReturnType<typeof contextualGraph>;
  createStorage: () => DataGraphDefaultStorage;
  watchStatements: () => {
    mock: { calls: readonly unknown[] };
    mockClear(): void;
    mockRestore(): void;
  };
}) => {
  it('enforces v2 source, intermediate and target scopes in one SQL read, including complement', async () => {
    const storage = createStorage();
    const runtime = storage.createRuntime();
    type Authority = { excludedNodeId: string };
    const book: GraphReadPolicy<typeof graph.Book, Authority> = {
      entity: graph.Book,
      fields: {},
      selectionRelations: ['nodes'],
      modes: ['run'],
      cardinalities: ['many'],
      maxLimit: 25,
      scope: () => Selection.where(graph.Book, b => b.visible.eq(true)),
    };
    const node: GraphReadPolicy<typeof graph.Node, Authority> = {
      entity: graph.Node,
      fields: {
        id: { select: true, order: true },
        bookId: { select: true },
        parentId: { select: true },
        type: { select: true, filter: ['eq'] },
      },
      selectionRelations: ['children'],
      modes: ['run'],
      cardinalities: ['many'],
      maxLimit: 25,
      scope: ({ authority }) =>
        Selection.where(graph.Node, n => n.id.eq(authority.excludedNodeId)).not(),
    };

    const dispatch = createGraphReadDispatcher({
      relationSelections: true,
      policies: [book, node],
      execute: read => Effect.runPromise(runtime.run(read, undefined)),
    });
    const selected = Selection.all(graph.Book).parts.chapters;
    const request = toGraphReadRequestV2(
      selected.toQuery().orderBy(n => n.id.asc()),
      'run',
    );
    const spy = watchStatements();
    try {
      const result = await dispatch(request, { authority: { excludedNodeId: 'orphan' } });
      expect(result).toEqual({
        kind: 'graph-read-result',
        value: graph.dataset.ImageNode.slice(2, 4),
      });
      expect(spy.mock.calls).toHaveLength(1);
      const application = ontahi({
        storage,
        entities: { ImageBook: graph.Book, ImageNode: graph.Node, ImageTag: graph.Tag },
      });
      const applicationDispatch = application.createGraphReadDispatcher([book, node]);
      const transport = vi.fn(async (input: unknown) =>
        applicationDispatch(JSON.parse(JSON.stringify(input)), {
          authority: { excludedNodeId: 'orphan' },
        }),
      );
      const remote = createRemoteDataGraphRuntime({ transport });
      spy.mockClear();
      expect(
        await Effect.runPromise(
          remote.run(
            selected.toQuery().orderBy(n => n.id.asc()),
            undefined,
          ),
        ),
      ).toEqual(graph.dataset.ImageNode.slice(2, 4));
      expect(transport).toHaveBeenCalledTimes(2);
      // Capability negotiation does not execute SQL or prefetch source membership.
      expect(spy.mock.calls).toHaveLength(1);
      expect(await dispatch(request, { authority: { excludedNodeId: 'p1' } })).toEqual({
        kind: 'graph-read-result',
        value: [],
      });
      expect(await dispatch(request, { authority: { excludedNodeId: 'c1' } })).toEqual({
        kind: 'graph-read-result',
        value: [graph.dataset.ImageNode[3]],
      });
      const complement = toGraphReadRequestV2(
        selected
          .not()
          .and(n => n.type.eq('chapter'))
          .toQuery()
          .orderBy(n => n.id.asc()),
        'run',
      );
      expect(await dispatch(complement, { authority: { excludedNodeId: 'c3' } })).toEqual({
        kind: 'graph-read-result',
        value: [graph.dataset.ImageNode[5], graph.dataset.ImageNode[6]].sort((a, b) =>
          a!.id.localeCompare(b!.id),
        ),
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('matches in-memory navigation, count and final shaping without prefetch', async () => {
    const runtime = createStorage().createRuntime();
    const memory = createInMemoryDataGraphRuntime({
      entities: [graph.Book, graph.Node, graph.Tag],
      dataset: graph.dataset,
    });
    const read = graph.chapters
      .toQuery()
      .orderBy(n => n.id.asc())
      .limit(1);
    const spy = watchStatements();
    try {
      expect(await Effect.runPromise(runtime.run(read, undefined))).toEqual(
        await Effect.runPromise(memory.run(read, undefined)),
      );
      expect(spy.mock.calls).toHaveLength(1);
      expect(await Effect.runPromise(runtime.count(read, undefined))).toBe(2);
      expect(await Effect.runPromise(runtime.get(read, undefined))).toEqual(
        graph.dataset.ImageNode[2],
      );
      expect(
        Array.from(await Effect.runPromise(Stream.runCollect(runtime.stream(read, undefined)))),
      ).toEqual([graph.dataset.ImageNode[2]]);
    } finally {
      spy.mockRestore();
    }
  });
  it('validates exact-one contextual membership in the same SQL statement before limit one', async () => {
    const runtime = createStorage().createRuntime();
    const read = graph.chapters.toQuery().limit(1).one().read;
    const spy = watchStatements();
    try {
      await expect(Effect.runPromise(runtime.run(read, undefined))).rejects.toThrow(
        'Expected exactly one',
      );
      expect(spy.mock.calls).toHaveLength(1);
      await expect(Effect.runPromise(runtime.count(read, undefined))).rejects.toThrow(
        'Expected exactly one',
      );
      expect(spy.mock.calls).toHaveLength(2);
      const single = graph.chapters
        .and(n => n.id.eq('c1'))
        .toQuery()
        .one().read;
      expect(await Effect.runPromise(runtime.run(single, undefined))).toEqual([
        graph.dataset.ImageNode[2],
      ]);
      const empty = graph.chapters
        .and(n => n.id.eq('orphan'))
        .toQuery()
        .one().read;
      await expect(Effect.runPromise(runtime.run(empty, undefined))).rejects.toThrow(
        'Expected exactly one',
      );
      expect(spy.mock.calls).toHaveLength(4);
    } finally {
      spy.mockRestore();
    }
  });

  it('preserves empty sets, complement and union', async () => {
    const runtime = createStorage().createRuntime();
    const memory = createInMemoryDataGraphRuntime({
      entities: [graph.Book, graph.Node],
      dataset: graph.dataset,
    });
    const selections = [
      Selection.none(graph.Book).parts,
      graph.chapters.not(),
      graph.chapters.or(n => n.id.eq('root')),
    ];
    for (const selection of selections) {
      const read = selection.toQuery().orderBy(n => n.id.asc());
      expect(await Effect.runPromise(runtime.run(read, undefined))).toEqual(
        await Effect.runPromise(memory.run(read, undefined)),
      );
    }
  });
  it('unions shared many-to-many targets without duplicates', async () => {
    const runtime = createStorage().createRuntime();
    const read = Selection.all(graph.Book)
      .through('tags')
      .toQuery()
      .orderBy(t => t.id.asc());
    const relationships: RelationshipFact[] = graph.bookTags.map(([book, tag]) => ({
      relation: {
        sourceEntityName: graph.Book.name,
        targetEntityName: graph.Tag.name,
        relationName: 'tags',
        cardinality: 'many-to-many',
      },
      source: createEntityRef(graph.Book, { id: book }),
      target: createEntityRef(graph.Tag, { id: tag }),
    }));
    const memory = createInMemoryDataGraphRuntime({
      entities: [graph.Book, graph.Node, graph.Tag],
      dataset: graph.dataset,
      relationships,
    });
    expect(await Effect.runPromise(runtime.run(read, undefined))).toEqual(
      await Effect.runPromise(memory.run(read, undefined)),
    );
    expect(await Effect.runPromise(runtime.count(read, undefined))).toBe(2);
  });
  it('supports belongs-to navigation and excludes null links', async () => {
    const runtime = createStorage().createRuntime();
    const memory = createInMemoryDataGraphRuntime({
      entities: [graph.Book, graph.Node],
      dataset: graph.dataset,
    });
    for (const source of [
      Selection.all(graph.Node),
      Selection.where(graph.Node, n => n.id.eq('orphan')),
    ]) {
      const read = source
        .through('book')
        .toQuery()
        .orderBy(b => b.id.asc());
      expect(await Effect.runPromise(runtime.run(read, undefined))).toEqual(
        await Effect.runPromise(memory.run(read, undefined)),
      );
    }
  });
};
