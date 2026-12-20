import { createEntityTaskPersistence } from '@ontahi/sql/tasks/persistence';

import {
  createSqliteDataGraphStorage,
  SqliteDataGraphError,
  type SqliteDataGraphDatabase,
} from '../data-graph/index.js';

export const initializeSqliteEntityTaskTables = (database: SqliteDataGraphDatabase) => {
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
};

export const isSqliteEntityTaskConflict = (error: Error) => {
  if (!(error instanceof SqliteDataGraphError)) return false;
  const { cause } = error;
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'errcode' in cause &&
    typeof cause.errcode === 'number' &&
    (cause.errcode & 0xff) === 5
  ); // SQLITE_BUSY
};

/** Configure Entity task persistence on a SQLite connection without choosing an executor. */
export const createSqliteEntityTaskPersistence = ({
  database,
  leaseMs,
  now,
}: {
  database: SqliteDataGraphDatabase;
  leaseMs?: number;
  now?: () => number;
}) => {
  initializeSqliteEntityTaskTables(database);
  const binding = createEntityTaskPersistence({
    storage: createSqliteDataGraphStorage({ database }),
    leaseMs,
    now,
    isTransientConflict: isSqliteEntityTaskConflict,
  });
  binding.storage.bindEntities([binding.entity]);
  return binding;
};
