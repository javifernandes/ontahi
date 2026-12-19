import assert from 'node:assert/strict';

import {
  field,
  graphSchema,
  mutateEntity,
  query,
  selection,
  type EntityMutationCommand,
} from '@ontahi/core';
import { entity } from '@ontahi/core/runtime/server';
import { Effect } from 'effect';

import { verifyDurableExecutionTransition } from './durable-execution-transition.test-support.js';

const documentFields = {
  id: field.id(),
  status: field.enum(['draft', 'published']),
  body: field.string(),
};

export const DocumentSearchProjection = entity({
  name: 'DocumentSearchProjection',
  fields: {
    id: field.id(),
    owner: field.nullable(field.string()),
    epoch: field.number(),
    leaseUntil: field.number(),
    content: field.nullable(field.string()),
  },
});

export const createDocumentIndexTables = `
  CREATE TABLE reindex_documents (
    id TEXT PRIMARY KEY, status TEXT NOT NULL, body TEXT NOT NULL
  );
  CREATE TABLE document_search_projections (
    id TEXT PRIMARY KEY REFERENCES reindex_documents(id),
    owner TEXT, epoch INTEGER NOT NULL, lease_until INTEGER NOT NULL, content TEXT
  );
`;

const index = mutateEntity(DocumentSearchProjection);
const id = 'doc-1';
const documentValues = { id, status: 'published', body: 'Hello Ontahí' } as const;
export const readDocumentIndex = query(DocumentSearchProjection).where(row => row.id.eq(id));
export type ExecuteLeaseCommand = (
  command: EntityMutationCommand,
) => Promise<{ readonly updated: readonly unknown[] }>;

export type ReindexExecutorOptions = {
  owner: string;
  now: () => number;
  buildIndex: (body: string) => Promise<string>;
};

export const defineReindexDocument = (
  options: ReindexExecutorOptions & {
    execute: ExecuteLeaseCommand;
    readProjection: (id: string) => Promise<{ epoch: number } | null>;
    readDocument: (id: string) => Promise<{ body: string } | null>;
  },
) =>
  entity({
    name: 'ReindexDocument',
    fields: documentFields,
    operations: ({ operation }) => ({
      reindex: operation({
        input: graphSchema.object({ documentId: field.id() }),
        output: graphSchema.object({ status: field.enum(['busy', 'published', 'superseded']) }),
        run: ({ documentId }) =>
          Effect.promise(async () => {
            const byId = selection(DocumentSearchProjection, row => row.id.eq(documentId));
            const { owner, execute } = options;
            const current = await options.readProjection(documentId);
            assert.ok(current);
            const now = options.now();
            const epoch = current.epoch + 1;
            const claim = await execute(
              index.updateSelection(
                byId
                  .and(row => row.epoch.eq(current.epoch))
                  .and(row => row.leaseUntil.lte(now))
                  .toAst(),
                { owner, epoch, leaseUntil: now + 10 },
              ),
            );
            if (claim.updated.length === 0) return { status: 'busy' as const };

            const document = await options.readDocument(documentId);
            assert.ok(document);
            const content = await options.buildIndex(document.body);
            const finishedAt = options.now();
            const publication = await execute(
              index.updateSelection(
                byId
                  .and(row => row.owner.eq(owner))
                  .and(row => row.epoch.eq(epoch))
                  .and(row => row.leaseUntil.gt(finishedAt))
                  .toAst(),
                { content, owner: null, leaseUntil: 0 },
              ),
            );
            return {
              status: publication.updated.length ? ('published' as const) : ('superseded' as const),
            };
          }),
      }),
    }),
  });

export const seedDocumentIndex = (execute: ExecuteLeaseCommand) =>
  execute(index.create({ id, owner: null, epoch: 0, leaseUntil: 0, content: null }));

export const seedReindexDocument = (entity: ReturnType<typeof defineReindexDocument>) =>
  mutateEntity(entity).create(documentValues);

type Host = {
  execute: ExecuteLeaseCommand;
  seed: () => Promise<void>;
  reindex: (input: { documentId: string }) => Promise<unknown>;
  readDocument: () => Promise<unknown>;
  readIndex: () => Promise<unknown>;
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

export async function verifyDocumentIndexLease(
  mountA: (options: ReindexExecutorOptions) => Host,
  mountB: (options: ReindexExecutorOptions) => Host,
) {
  const originalStarted = deferred();
  const recoveryStarted = deferred();
  const resumeOriginal = deferred();
  const resumeRecovery = deferred();
  let now = 100;
  const a = mountA({
    owner: 'executor-a',
    now: () => now,
    buildIndex: async body => {
      originalStarted.resolve();
      await resumeOriginal.promise;
      return `stale: ${body.toLowerCase()}`;
    },
  });
  const b = mountB({
    owner: 'executor-b',
    now: () => now,
    buildIndex: async body => {
      recoveryStarted.resolve();
      await resumeRecovery.promise;
      return body.toLowerCase();
    },
  });

  await verifyDurableExecutionTransition(a.execute, b.execute);
  await a.seed();
  const input = { documentId: id };
  const original = a.reindex(input);
  let early: Promise<unknown> | undefined;
  let recovery: Promise<unknown> | undefined;
  try {
    // Fail promptly if an Operation returns before acquiring its lease.
    const waitForClaim = (started: Promise<void>, invocation: Promise<unknown>) =>
      Promise.race([
        started,
        invocation.then(result =>
          assert.fail(`Expected an acquired lease: ${JSON.stringify(result)}`),
        ),
      ]);
    await waitForClaim(originalStarted.promise, original);
    now = 109;
    early = b.reindex(input);
    assert.deepEqual(
      await Promise.race([
        early,
        recoveryStarted.promise.then(() =>
          assert.fail('Recovery entered before the lease expired.'),
        ),
      ]),
      {
        kind: 'success',
        ok: true,
        value: { status: 'busy' },
      },
    );
    now = 110;
    recovery = b.reindex(input);
    await waitForClaim(recoveryStarted.promise, recovery);
    now = 111;
    resumeOriginal.resolve();
    assert.deepEqual(await original, {
      kind: 'success',
      ok: true,
      value: { status: 'superseded' },
    });
    assert.deepEqual(await a.readIndex(), {
      id,
      owner: 'executor-b',
      epoch: 2,
      leaseUntil: 120,
      content: null,
    });
    resumeRecovery.resolve();
    assert.deepEqual(await recovery, { kind: 'success', ok: true, value: { status: 'published' } });
    assert.deepEqual(await b.readIndex(), {
      id,
      owner: null,
      epoch: 2,
      leaseUntil: 0,
      content: 'hello ontahí',
    });
    assert.deepEqual(await a.readDocument(), documentValues);
  } finally {
    resumeOriginal.resolve();
    resumeRecovery.resolve();
    await Promise.allSettled([original, early, recovery]);
  }
}
