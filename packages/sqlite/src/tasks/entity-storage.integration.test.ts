import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ontahi } from '@ontahi/core/runtime/server';
import { verifyTaskStorageConformance } from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';
import { expect, it } from 'vitest';

import { verifyEntityTaskStorageRestart } from '../../../sql/src/tasks/entity-storage-restart.test-support.js';
import {
  verifyEntityTaskInteraction,
  verifyEntityTaskTimer,
} from '../../../sql/src/tasks/entity-storage-waits.test-support.js';
import type { SqliteDataGraphDatabase } from '../data-graph/index.js';

import { createSqliteEntityTasks } from './index.js';

type Database = SqliteDataGraphDatabase & { close(): void };
const native = process.getBuiltinModule('node:sqlite') as
  | { DatabaseSync: new (filename: string) => Database }
  | undefined;

const withDatabase = async (test: (open: () => Database) => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-entity-tasks-'));
  const connections: Database[] = [];
  try {
    await test(() => {
      const database = new native!.DatabaseSync(join(dir, 'app.sqlite'));
      connections.push(database);
      return database;
    });
  } finally {
    for (const database of connections) database.close();
    await rm(dir, { recursive: true, force: true });
  }
};

it.skipIf(!native)('preserves the existing TaskStorage persistence contract', () =>
  withDatabase(async open => {
    await verifyTaskStorageConformance({
      createStorage: () => {
        const backend = createSqliteEntityTasks({ database: open() });
        ontahi({ storage: backend.storage, entities: [backend.entity], tasks: backend.tasks });
        return backend.tasks.storage;
      },
    });
  }),
);

it.skipIf(!native)('reopens runs created before the revision column', () =>
  withDatabase(async open => {
    const database = open();
    const original = createSqliteEntityTasks({ database });
    ontahi({ storage: original.storage, entities: [original.entity], tasks: original.tasks });
    const ref = { taskId: 'Migration.checkpoint', runId: 'existing' };
    const checkpoint = { version: 1 as const, state: { step: 'finish' } };
    await Effect.runPromise(original.tasks.storage.create({ ...ref, checkpoint }));
    database.exec('ALTER TABLE ontahi_task_executions DROP COLUMN revision');

    const reopened = createSqliteEntityTasks({ database: open() });
    ontahi({ storage: reopened.storage, entities: [reopened.entity], tasks: reopened.tasks });
    await Effect.runPromise(reopened.tasks.storage.update(ref, { status: 'running' }));
    await expect(Effect.runPromise(reopened.tasks.storage.loadSource(ref))).resolves.toMatchObject({
      status: 'running',
      checkpoint,
    });
  }),
);

it.skipIf(!native)('reopens the SQLite default storage and fences late durable completion', () =>
  withDatabase(open =>
    verifyEntityTaskStorageRestart(options =>
      createSqliteEntityTasks({ database: open(), ...options }),
    ),
  ),
);

it.skipIf(!native)('renews a long SQLite run and recovers it after the worker stops', () =>
  withDatabase(open =>
    verifyEntityTaskStorageRestart(
      options => createSqliteEntityTasks({ database: open(), ...options }),
      'renewal',
    ),
  ),
);

it.skipIf(!native)('resumes a SQLite Durable Operation after competing Interaction responses', () =>
  withDatabase(open =>
    verifyEntityTaskInteraction(options =>
      createSqliteEntityTasks({ database: open(), ...options }),
    ),
  ),
);

it.skipIf(!native)(
  'consumes a due SQLite timer once and recovers its interrupted continuation',
  () =>
    withDatabase(open =>
      verifyEntityTaskTimer(options => createSqliteEntityTasks({ database: open(), ...options })),
    ),
);
