import { createEntityTasks, type EntityTaskBinding } from '@ontahi/sql/tasks';
import { Effect } from 'effect';

import {
  createSqliteDataGraphStorage,
  SqliteDataGraphError,
  type SqliteDataGraphDatabase,
  type SqliteDataGraphStorage,
} from '../data-graph/index.js';
import { connectionLock } from '../data-graph/runtime.js';
import type { SqliteEventDatabase } from '../events/database.js';
import { createSqliteEventRuntime, createSqliteTaskWorkerEventRuntime } from '../events/runtime.js';

type Options = {
  leaseMs?: number;
  now?: () => number;
} & (
  | { database: SqliteDataGraphDatabase; retainedEvents?: false }
  | { database: SqliteDataGraphDatabase & SqliteEventDatabase; retainedEvents: true }
);

/** Opt-in SQLite persistence for explicit checkpoints, driven by known run identity. */
export const createSqliteEntityTasks = (
  options: Options,
): EntityTaskBinding<SqliteDataGraphStorage> => {
  const { database, leaseMs, now } = options;
  database.exec('BEGIN IMMEDIATE');
  try {
    database.exec(`
      CREATE TABLE IF NOT EXISTS ontahi_task_execution_admissions (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, revision INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ontahi_task_executions (
        id TEXT PRIMARY KEY, created_at TEXT NOT NULL,
        actor_kind TEXT, actor_id TEXT, subject_type TEXT, subject_id TEXT,
        status TEXT NOT NULL, owner TEXT, epoch INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0, observation_sequence INTEGER NOT NULL DEFAULT 0,
        lease_until INTEGER NOT NULL, timer_due_at_ms INTEGER,
        source TEXT NOT NULL CHECK (json_valid(source))
      );
      CREATE TABLE IF NOT EXISTS ontahi_task_execution_observations (
        id TEXT PRIMARY KEY, execution_id TEXT NOT NULL REFERENCES ontahi_task_executions(id) ON DELETE CASCADE,
        sequence INTEGER NOT NULL, snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
        UNIQUE (execution_id, sequence)
      );
      CREATE INDEX IF NOT EXISTS ontahi_task_executions_runnable
        ON ontahi_task_executions (status, lease_until);
      CREATE INDEX IF NOT EXISTS ontahi_task_executions_recent
        ON ontahi_task_executions (created_at DESC, id);
      CREATE INDEX IF NOT EXISTS ontahi_task_executions_actor
        ON ontahi_task_executions (actor_kind, actor_id, created_at DESC, id);
      CREATE INDEX IF NOT EXISTS ontahi_task_executions_subject
        ON ontahi_task_executions (subject_type, subject_id, created_at DESC, id);
    `);
    const columns = database.prepare('PRAGMA table_info(ontahi_task_executions)').all() as {
      name: string;
    }[];
    if (!columns.some(column => column.name === 'revision')) {
      database.exec(
        'ALTER TABLE ontahi_task_executions ADD COLUMN revision INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (!columns.some(column => column.name === 'observation_sequence')) {
      database.exec(
        'ALTER TABLE ontahi_task_executions ADD COLUMN observation_sequence INTEGER NOT NULL DEFAULT 0',
      );
    }
    if (!columns.some(column => column.name === 'timer_due_at_ms')) {
      database.exec(`
        ALTER TABLE ontahi_task_executions ADD COLUMN timer_due_at_ms INTEGER;
        UPDATE ontahi_task_executions
           SET timer_due_at_ms = json_extract(source, '$.checkpoint.timer.dueAtMs')
         WHERE status = 'waiting';
      `);
    }
    database.exec(`
      CREATE INDEX IF NOT EXISTS ontahi_task_executions_timers
        ON ontahi_task_executions (status, timer_due_at_ms);
      COMMIT;
    `);
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
  const retainedEvents = options.retainedEvents
    ? {
        runtime: createSqliteEventRuntime({
          database: options.database,
          serialize: work =>
            Effect.runPromise(connectionLock(database).withPermits(1)(Effect.sync(work))),
        }),
        scoped: createSqliteTaskWorkerEventRuntime(options.database),
      }
    : undefined;
  if (retainedEvents) {
    retainedEvents.runtime = {
      ...retainedEvents.runtime,
      capabilities: {
        ...retainedEvents.runtime.capabilities,
        atomicPublication: true,
      },
    };
  }
  const storage = createSqliteDataGraphStorage({
    database,
    atomicEvents: retainedEvents && {
      runtime: retainedEvents.runtime,
      accept: retainedEvents.scoped.accept,
    },
  });
  return createEntityTasks({
    storage,
    retainedEvents: retainedEvents && {
      runtime: retainedEvents.runtime,
      transaction: work =>
        storage.createRuntime().transaction(graph => work(graph, retainedEvents.scoped)),
    },
    leaseMs,
    now,
    isTransientConflict: error => {
      if (!(error instanceof SqliteDataGraphError)) return false;
      const { cause } = error;
      return (
        typeof cause === 'object' &&
        cause !== null &&
        'errcode' in cause &&
        typeof cause.errcode === 'number' &&
        (cause.errcode & 0xff) === 5
      ); // SQLITE_BUSY
    },
  });
};
