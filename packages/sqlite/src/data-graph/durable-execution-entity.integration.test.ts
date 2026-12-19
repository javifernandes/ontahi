import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { query } from '@ontahi/core';
import { ontahi } from '@ontahi/core/runtime/server';
import { Effect, Schedule } from 'effect';
import { it } from 'vitest';

import {
  createDocumentIndexTables,
  DocumentSearchProjection,
  readDocumentIndex,
  defineReindexDocument,
  seedDocumentIndex,
  seedReindexDocument,
  verifyDocumentIndexLease,
  type ExecuteLeaseCommand,
  type ReindexExecutorOptions,
} from '../../../sql/src/data-graph/document-index-lease.test-support.js';
import {
  createDurableExecutionTable,
  DurableOperationExecution,
} from '../../../sql/src/data-graph/durable-execution-transition.test-support.js';

import {
  createDurableOperationRunTable,
  verifyEntityBackedDurableOperation,
} from '../../../sql/src/data-graph/entity-backed-durable-operation.test-support.js';

import { createSqliteDataGraphStorage, type SqliteDataGraphDatabase } from './index.js';

const sqlite = process.getBuiltinModule('node:sqlite') as
  | { DatabaseSync: new (filename: string) => SqliteDataGraphDatabase & { close(): void } }
  | undefined;

it.skipIf(!sqlite)(
  'fences Entity transitions, document reindexing and durable checkpoint recovery',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ontahi-execution-entity-'));
    const filename = join(dir, 'graph.sqlite');
    const first = new sqlite!.DatabaseSync(filename);
    const second = new sqlite!.DatabaseSync(filename);
    try {
      first.exec(
        createDurableExecutionTable +
          createDocumentIndexTables +
          createDurableOperationRunTable('TEXT'),
      );
      const mount = (database: SqliteDataGraphDatabase) => (options: ReindexExecutorOptions) => {
        const storage = createSqliteDataGraphStorage({ database });
        const Document = defineReindexDocument({
          ...options,
          execute: command => execute(command),
          readProjection: id =>
            Effect.runPromise(
              runtime.get(
                query(DocumentSearchProjection).where(row => row.id.eq(id)),
                undefined,
              ),
            ),
          readDocument: id =>
            Effect.runPromise(
              runtime.get(
                query(Document).where(row => row.id.eq(id)),
                undefined,
              ),
            ),
        });
        const application = ontahi({
          storage,
          entities: [DurableOperationExecution, Document, DocumentSearchProjection],
        });
        const runtime = storage.createRuntime();
        const execute: ExecuteLeaseCommand = command =>
          Effect.runPromise(
            runtime.runEntityMutationCommand(command).pipe(
              Effect.retry({
                schedule: Schedule.spaced('5 millis').pipe(Schedule.intersect(Schedule.recurs(5))),
                while: error => {
                  const cause = error.cause;
                  return (
                    typeof cause === 'object' &&
                    cause !== null &&
                    'errcode' in cause &&
                    cause.errcode === 5
                  );
                },
              }),
            ),
          );
        return {
          execute,
          reindex: application.graph.entities.ReindexDocument.reindex,
          seed: async () => {
            await execute(seedReindexDocument(Document));
            await seedDocumentIndex(execute);
          },
          readDocument: () =>
            Effect.runPromise(
              runtime.get(
                query(Document).where(row => row.id.eq('doc-1')),
                undefined,
              ),
            ),
          readIndex: () => Effect.runPromise(runtime.get(readDocumentIndex, undefined)),
        };
      };

      await verifyDocumentIndexLease(mount(first), mount(second));
      await verifyEntityBackedDurableOperation(
        createSqliteDataGraphStorage({ database: first }),
        createSqliteDataGraphStorage({ database: second }),
      );
    } finally {
      second.close();
      first.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
