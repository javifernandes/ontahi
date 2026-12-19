import { createEntityTasks, type EntityTaskBinding } from '@ontahi/sql';
import type { Pool } from 'pg';

import { PostgresDataGraphError } from '../data-graph/runtime-error.js';
import {
  createPostgresDataGraphStorage,
  type PostgresDataGraphStorage,
} from '../data-graph/storage.js';
import { inTransaction } from '../events/runtime.js';

/** Opt-in PostgreSQL persistence for explicit checkpoints, driven by known run identity. */
export const createPostgresEntityTasks = async ({
  pool,
  leaseMs,
  now,
}: {
  pool: Pick<Pool, 'connect' | 'query'>;
  leaseMs?: number;
  now?: () => number;
}): Promise<EntityTaskBinding<PostgresDataGraphStorage>> => {
  await inTransaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('ontahi.task-executions.schema'))");
    await client.query(`
    CREATE TABLE IF NOT EXISTS ontahi_task_executions (
      id TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL,
      actor_kind TEXT, actor_id TEXT, subject_type TEXT, subject_id TEXT,
      status TEXT NOT NULL, owner TEXT, epoch DOUBLE PRECISION NOT NULL,
      revision DOUBLE PRECISION NOT NULL, lease_until DOUBLE PRECISION NOT NULL,
      timer_due_at_ms DOUBLE PRECISION,
      source JSONB NOT NULL
    );
    ALTER TABLE ontahi_task_executions ADD COLUMN IF NOT EXISTS timer_due_at_ms DOUBLE PRECISION;
    UPDATE ontahi_task_executions
       SET timer_due_at_ms = (source -> 'checkpoint' -> 'timer' ->> 'dueAtMs')::double precision
     WHERE status = 'waiting' AND timer_due_at_ms IS NULL
       AND source -> 'checkpoint' -> 'timer' ->> 'dueAtMs' IS NOT NULL;
    CREATE INDEX IF NOT EXISTS ontahi_task_executions_timers
      ON ontahi_task_executions (status, timer_due_at_ms);
    CREATE INDEX IF NOT EXISTS ontahi_task_executions_runnable
      ON ontahi_task_executions (status, lease_until);
    CREATE INDEX IF NOT EXISTS ontahi_task_executions_recent
      ON ontahi_task_executions (created_at DESC, id);
    CREATE INDEX IF NOT EXISTS ontahi_task_executions_actor
      ON ontahi_task_executions (actor_kind, actor_id, created_at DESC, id);
    CREATE INDEX IF NOT EXISTS ontahi_task_executions_subject
      ON ontahi_task_executions (subject_type, subject_id, created_at DESC, id);
    `);
  });
  return createEntityTasks({
    storage: createPostgresDataGraphStorage({ pool }),
    leaseMs,
    now,
    isDuplicateRun: error =>
      error instanceof PostgresDataGraphError &&
      (error.cause as { code?: string } | undefined)?.code === '23505',
  });
};
