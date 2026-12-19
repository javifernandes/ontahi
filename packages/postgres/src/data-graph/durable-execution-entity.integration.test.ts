import { randomUUID } from 'node:crypto';

import { query } from '@ontahi/core';
import { ontahi } from '@ontahi/core/runtime/server';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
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
  const external = process.env.ONTAHI_POSTGRES_TEST_URL || undefined;
  const container = external
    ? undefined
    : await new PostgreSqlContainer('postgres:17-alpine').start();
  const connectionString = external ?? container?.getConnectionUri();
  const schema = `ontahi_test_${randomUUID().replaceAll('-', '')}`;
  const admin = external ? new Pool({ connectionString, max: 1 }) : undefined;
  try {
    await admin?.query(`CREATE SCHEMA "${schema}"`);
    const options = external ? `-c search_path=${schema}` : undefined;
    const first = new Pool({ connectionString, options, max: 1 });
    const second = new Pool({ connectionString, options, max: 1 });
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
    try {
      await admin?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await admin?.end();
      await container?.stop();
    }
  }
}, 60_000);
