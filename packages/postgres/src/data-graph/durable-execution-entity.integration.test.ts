import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { query } from '@ontahi/core';
import { ontahi } from '@ontahi/core/runtime/server';
import { Effect } from 'effect';
import { Pool } from 'pg';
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

import { createPostgresDataGraphStorage } from './storage.js';

it('fences Entity transitions, document reindexing and durable checkpoint recovery', async () => {
  const container = await new PostgreSqlContainer('postgres:17-alpine').start();
  try {
    const first = new Pool({ connectionString: container.getConnectionUri(), max: 1 });
    const second = new Pool({ connectionString: container.getConnectionUri(), max: 1 });
    try {
      await first.query(
        createDurableExecutionTable +
          createDocumentIndexTables +
          createDurableOperationRunTable('JSONB'),
      );
      const mount = (pool: Pool) => (options: ReindexExecutorOptions) => {
        const storage = createPostgresDataGraphStorage({ pool });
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
          Effect.runPromise(runtime.runEntityMutationCommand(command));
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
        createPostgresDataGraphStorage({ pool: first }),
        createPostgresDataGraphStorage({ pool: second }),
      );
    } finally {
      await Promise.all([first.end(), second.end()]);
    }
  } finally {
    await container.stop();
  }
}, 60_000);
