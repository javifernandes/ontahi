import { toTaskFailure } from '@ontahi/core/runtime/server/tasks';
import { createEntityTasks, type EntityTaskBinding } from '@ontahi/sql/tasks';
import { Effect } from 'effect';
import type { Pool } from 'pg';

import { PostgresDataGraphError } from '../data-graph/runtime-error.js';
import {
  preparePostgresDataGraphStorage,
  type PostgresDataGraphStorage,
} from '../data-graph/storage.js';
import {
  preparePostgresEventRuntime,
  createTaskWorkerEventRuntime,
  inTransaction,
} from '../events/runtime.js';
import { createPostgresEventSchemaSql } from '../events/schema.js';

/** Opt-in PostgreSQL persistence for explicit checkpoints, driven by known run identity. */
export const createPostgresEntityTasks = async ({
  pool,
  leaseMs,
  now,
  retainedEvents = false,
}: {
  pool: Pick<Pool, 'connect' | 'query'>;
  leaseMs?: number;
  now?: () => number;
  retainedEvents?: boolean;
}): Promise<EntityTaskBinding<PostgresDataGraphStorage>> => {
  await inTransaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('ontahi.task-executions.schema'))");
    await client.query(`
    CREATE TABLE IF NOT EXISTS ontahi_task_execution_admissions (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, revision DOUBLE PRECISION NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ontahi_task_executions (
      id TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL,
      actor_kind TEXT, actor_id TEXT, subject_type TEXT, subject_id TEXT,
      status TEXT NOT NULL, owner TEXT, epoch DOUBLE PRECISION NOT NULL,
      revision DOUBLE PRECISION NOT NULL, observation_sequence DOUBLE PRECISION NOT NULL DEFAULT 0,
      lease_until DOUBLE PRECISION NOT NULL,
      timer_due_at_ms DOUBLE PRECISION,
      source JSONB NOT NULL
    );
    ALTER TABLE ontahi_task_executions ADD COLUMN IF NOT EXISTS observation_sequence DOUBLE PRECISION NOT NULL DEFAULT 0;
    CREATE TABLE IF NOT EXISTS ontahi_task_execution_observations (
      id TEXT PRIMARY KEY, execution_id TEXT NOT NULL REFERENCES ontahi_task_executions(id) ON DELETE CASCADE,
      sequence DOUBLE PRECISION NOT NULL, snapshot JSONB NOT NULL,
      UNIQUE (execution_id, sequence)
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
    if (retainedEvents) {
      for (const statement of createPostgresEventSchemaSql()) {
        await client.query(statement.replace(/^CREATE (TABLE|INDEX) /, 'CREATE $1 IF NOT EXISTS '));
      }
    }
  });
  const events = retainedEvents ? preparePostgresEventRuntime({ pool }) : undefined;
  const eventRuntime = events && {
    ...events.runtime,
    capabilities: { ...events.runtime.capabilities, atomicPublication: true },
  };
  const { storage, runtimeOnConnection } = preparePostgresDataGraphStorage({
    pool,
    atomicEvents:
      events && eventRuntime
        ? client => ({
            runtime: eventRuntime,
            accept: createTaskWorkerEventRuntime(client, {}).accept,
            notifyCommitted: events.notifyCommitted,
          })
        : undefined,
  });
  return createEntityTasks({
    storage,
    retainedEvents: eventRuntime
      ? {
          runtime: eventRuntime,
          transaction: work =>
            Effect.tryPromise({
              try: () =>
                inTransaction(pool, async client => {
                  const result = await Effect.runPromise(
                    Effect.either(
                      work(runtimeOnConnection(client), createTaskWorkerEventRuntime(client, {})),
                    ),
                  );
                  if (result._tag === 'Left') throw result.left;
                  return result.right;
                }),
              catch: cause => (cause instanceof Error ? cause : toTaskFailure(cause)),
            }),
        }
      : undefined,
    leaseMs,
    now,
    isDuplicateRun: error =>
      error instanceof PostgresDataGraphError &&
      (error.cause as { code?: string } | undefined)?.code === '23505',
  });
};
