import { toTaskFailure } from '@ontahi/core/runtime/server/tasks';
import { createEntityTasks, type EntityTaskBinding } from '@ontahi/sql/tasks';
import { Effect } from 'effect';
import type { Pool } from 'mysql2/promise';

import { MysqlDataGraphError } from '../data-graph/runtime-error.js';
import { prepareMysqlDataGraphStorage, type MysqlDataGraphStorage } from '../data-graph/storage.js';
import { createTaskWorkerEventRuntime, prepareMysqlEventRuntime } from '../events/runtime.js';
import { createMysqlEventSchemaSql } from '../events/schema.js';

const schema = [
  `CREATE TABLE IF NOT EXISTS ontahi_task_execution_admissions (
    id varchar(768) PRIMARY KEY,
    run_id text NOT NULL,
    revision double NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS ontahi_task_executions (
    id varchar(640) PRIMARY KEY,
    created_at varchar(30) NOT NULL,
    actor_kind varchar(255), actor_id varchar(255),
    subject_type varchar(255), subject_id varchar(255),
    status varchar(32) NOT NULL, owner text,
    epoch double NOT NULL, revision double NOT NULL,
    observation_sequence double NOT NULL DEFAULT 0,
    lease_until double NOT NULL, timer_due_at_ms double,
    source json NOT NULL,
    INDEX ontahi_task_executions_timers (status, timer_due_at_ms),
    INDEX ontahi_task_executions_runnable (status, lease_until),
    INDEX ontahi_task_executions_recent (created_at DESC, id),
    INDEX ontahi_task_executions_actor (actor_kind, actor_id, created_at DESC),
    INDEX ontahi_task_executions_subject (subject_type, subject_id, created_at DESC)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
  `CREATE TABLE IF NOT EXISTS ontahi_task_execution_observations (
    id varchar(768) PRIMARY KEY,
    execution_id varchar(640) NOT NULL,
    sequence double NOT NULL,
    snapshot json NOT NULL,
    FOREIGN KEY (execution_id) REFERENCES ontahi_task_executions(id) ON DELETE CASCADE,
    UNIQUE (execution_id, sequence)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin`,
];

/** Opt-in persistence for durable checkpoints using the MySQL Entity runtime. */
export const createMysqlEntityTasks = async ({
  pool,
  leaseMs,
  now,
  retainedEvents = false,
}: {
  pool: Pick<Pool, 'getConnection' | 'execute' | 'query'>;
  leaseMs?: number;
  now?: () => number;
  retainedEvents?: boolean;
}): Promise<EntityTaskBinding<MysqlDataGraphStorage>> => {
  for (const statement of schema) await pool.query(statement);
  if (retainedEvents) {
    for (const statement of createMysqlEventSchemaSql()) {
      await pool.query(statement.replace(/^CREATE TABLE /, 'CREATE TABLE IF NOT EXISTS '));
    }
  }
  const events = retainedEvents ? prepareMysqlEventRuntime({ pool }) : undefined;
  const eventRuntime = events && {
    ...events.runtime,
    capabilities: { ...events.runtime.capabilities, atomicPublication: true },
  };
  const { storage, runtimeOnConnection } = prepareMysqlDataGraphStorage({
    pool,
    atomicEvents:
      events && eventRuntime
        ? {
            lock: events.lock,
            onConnection: connection => ({
              runtime: eventRuntime,
              accept: createTaskWorkerEventRuntime(connection, {}).accept,
              notifyCommitted: events.notifyCommitted,
            }),
          }
        : undefined,
  });
  return createEntityTasks({
    storage,
    retainedEvents:
      events && eventRuntime
        ? {
            runtime: eventRuntime,
            transaction: work =>
              Effect.tryPromise({
                try: () =>
                  events.writer(async connection => {
                    const result = await Effect.runPromise(
                      Effect.either(
                        work(
                          runtimeOnConnection(connection),
                          createTaskWorkerEventRuntime(connection, {}),
                        ),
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
      error instanceof MysqlDataGraphError &&
      (error.cause as { code?: string } | undefined)?.code === 'ER_DUP_ENTRY',
  });
};
