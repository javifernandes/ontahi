import {
  pollTaskEventWait,
  toTaskFailure,
  type TaskRunSource,
} from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';
import type { Pool } from 'pg';

import { createTaskWorkerEventRuntime, inTransaction } from '../events/runtime.js';
import type { PostgresEventTableNames } from '../events/schema.js';

import { createPostgresTaskStorage } from './runtime.js';
import { resolvePostgresTaskTableName, type PostgresTaskTableNames } from './schema.js';

export const createPostgresTaskEventDeadlinePoller = ({
  pool,
  tables,
  events,
}: {
  pool: Pick<Pool, 'connect'>;
  tables?: PostgresTaskTableNames;
  events?: PostgresEventTableNames;
}) => {
  const table = resolvePostgresTaskTableName(tables);
  return (source: TaskRunSource) =>
    Effect.tryPromise({
      try: () =>
        inTransaction(pool, async client => {
          const wait = source.checkpoint?.eventWait;
          const token = source.runtime?.executionLease?.token;
          if (wait?.onTimeout !== 'continue' || !token) return undefined;
          const locked = await client.query(
            `SELECT 1 FROM "${table}"
             WHERE task_id = $1 AND run_id = $2 AND status = 'waiting'
               AND checkpoint -> 'eventWait' ->> 'id' = $3
               AND runtime -> 'executionLease' ->> 'token' = $4
               AND (runtime -> 'executionLease' ->> 'expiresAt')::timestamptz > clock_timestamp()
             FOR UPDATE`,
            [source.taskId, source.runId, wait.id, token],
          );
          if (!locked.rowCount) return undefined;
          const storage = createPostgresTaskStorage({ pool: client, tables });
          return pollTaskEventWait(
            {
              ...storage,
              claimEvent: (ref, id, checkpoint) =>
                storage.claimEvent(ref, id, { ...checkpoint, timerResume: true }),
            },
            await Effect.runPromise(storage.loadSource(source)),
            createTaskWorkerEventRuntime(client, { tables: events }),
            () => Effect.runPromise(storage.readTimerClock()),
          );
        }),
      catch: toTaskFailure,
    });
};
