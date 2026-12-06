import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { verifyTaskStorageConformance } from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';
import { afterEach, expect, it } from 'vitest';

import { verifyTaskStorageRestart } from '../../../core/src/runtime/server/tasks/task-storage-restart.test-support.js';

import { createSqliteTaskStorage, type SqliteTaskDatabase } from './index.js';

type TestDatabase = SqliteTaskDatabase & { close(): void };
const nativeSqlite = process.getBuiltinModule('node:sqlite') as
  | { DatabaseSync: new (filename: string) => TestDatabase }
  | undefined;
const enabled = Boolean(nativeSqlite);
const connections: TestDatabase[] = [];

const storage = (directory: string) => {
  const database = new nativeSqlite!.DatabaseSync(join(directory, 'tasks.sqlite'));
  connections.push(database);
  database.exec('PRAGMA busy_timeout = 5000');
  return createSqliteTaskStorage({ database });
};

afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
});

const isRestartChild = Boolean(process.env.ONTAHI_TASK_RESTART_PHASE);

it.skipIf(!enabled || isRestartChild)(
  'passes Task Storage conformance across connections',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-conformance-'));
    try {
      await verifyTaskStorageConformance({ createStorage: () => storage(directory) });
    } finally {
      for (const connection of connections.splice(0)) connection.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it.skipIf(!enabled || isRestartChild)('honors atomic admission across connections', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-admission-'));
  try {
    const first = storage(directory);
    const second = storage(directory);
    const admission = { key: 'once', policy: 'skip-if-completed' } as const;
    const ref = { taskId: 'task', runId: 'first' };
    const contender = { ...ref, runId: 'second' };
    const results = await Promise.all([
      Effect.runPromise(first.admit!(ref, admission)),
      Effect.runPromise(second.admit!(contender, admission)),
    ]);
    expect(results.filter(result => result.created)).toHaveLength(1);
    const winner = results[0]!.source;
    await Effect.runPromise(first.update(winner, { status: 'completed' }));
    await expect(Effect.runPromise(second.admit!(contender, admission))).resolves.toMatchObject({
      created: false,
      source: { runId: winner.runId, status: 'completed' },
    });
  } finally {
    for (const connection of connections.splice(0)) connection.close();
    await rm(directory, { recursive: true, force: true });
  }
});

verifyTaskStorageRestart(import.meta.url, storage, enabled);
