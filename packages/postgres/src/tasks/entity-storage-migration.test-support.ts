import { taskEventWaitSubscriptionId } from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';
import type { Pool } from 'pg';

import {
  migratedEntityRun,
  validateLegacyTransfer,
  verifyEntityTaskMigration,
  verifyEntityTaskWaitingEventMigration,
  validateWaitingEventDeliveries,
} from '../../../sql/src/tasks/entity-storage-migration.test-support.js';
import { inTransaction } from '../events/runtime.js';

import { resolvePostgresTaskTableName, taskAdmissionIndexPredicate } from './schema.js';

import {
  createPostgresEntityTasks,
  createPostgresTaskSchemaSql,
  createPostgresTaskStorage,
  createPostgresTaskWorker,
} from './index.js';

export async function verifyPostgresEntityTaskMigration(pool: Pool) {
  const tables = { runs: 'pilot_legacy_task_runs' };
  const legacyTable = `"${resolvePostgresTaskTableName(tables)}"`;
  for (const statement of createPostgresTaskSchemaSql(tables)) await pool.query(statement);
  const legacy = createPostgresTaskStorage({ pool, tables });
  const target = await createPostgresEntityTasks({ pool, retainedEvents: true });

  const pilot = {
    legacy,
    target,
    runLegacy: async (task, _ref, signal, declarations) =>
      Boolean(
        await createPostgresTaskWorker({
          pool,
          tables,
          tasks: [task],
          events: declarations ? { declarations } : undefined,
        }).runOnce(signal),
      ),
    failLegacyRetirement: async () => {
      await pool.query(`
        CREATE FUNCTION fail_pilot_retirement() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM ontahi_task_executions
              WHERE source ->> 'taskId' = OLD.task_id AND source ->> 'runId' = OLD.run_id
          ) THEN
            RAISE EXCEPTION 'forced migration rollback';
          END IF;
          RETURN OLD;
        END
        $$;
        CREATE TRIGGER fail_pilot_retirement BEFORE DELETE ON ${legacyTable}
        FOR EACH ROW EXECUTE FUNCTION fail_pilot_retirement();
      `);
      return async () => {
        await pool.query(`
          DROP TRIGGER fail_pilot_retirement ON ${legacyTable};
          DROP FUNCTION fail_pilot_retirement();
        `);
      };
    },
    migrate: taskId =>
      inTransaction(pool, async client => {
        // Block legacy claims and admissions while moving the namespace and publishing its fence.
        await client.query(`LOCK TABLE ${legacyTable} IN EXCLUSIVE MODE`);
        await client.query(`
        CREATE TABLE IF NOT EXISTS task_migration_fences (task_id TEXT PRIMARY KEY);
        CREATE OR REPLACE FUNCTION reject_legacy_task_after_migration() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF EXISTS (SELECT 1 FROM task_migration_fences WHERE task_id = NEW.task_id) THEN
            RAISE EXCEPTION 'Task namespace already migrated';
          END IF;
          RETURN NEW;
        END
        $$;
        CREATE OR REPLACE TRIGGER reject_legacy_task_after_migration BEFORE INSERT ON ${legacyTable}
          FOR EACH ROW EXECUTE FUNCTION reject_legacy_task_after_migration();
      `);
        const fence = await client.query(
          'SELECT task_id FROM task_migration_fences WHERE task_id = $1',
          [taskId],
        );
        if (fence.rowCount) return;
        const runs = await client.query<{
          run_id: string;
          worker_lease_until: Date | null;
          storage_time: Date;
        }>(
          `
        SELECT run_id, worker_lease_until, clock_timestamp() AS storage_time
          FROM ${legacyTable} WHERE task_id = $1
      `,
          [taskId],
        );
        const legacyOnConnection = createPostgresTaskStorage({ pool: client, tables });
        const sources = [];
        for (const row of runs.rows) {
          const source = await Effect.runPromise(
            legacyOnConnection.loadSource({ taskId, runId: row.run_id }),
          );
          validateLegacyTransfer(
            source,
            row.storage_time.getTime(),
            row.worker_lease_until?.getTime(),
          );
          const wait = source.checkpoint?.eventWait;
          if (wait) {
            const deliveries = await client.query<{ state: string }>(
              'SELECT state FROM ontahi_event_deliveries WHERE subscription_id = $1 FOR UPDATE',
              [taskEventWaitSubscriptionId(source, wait.id)],
            );
            validateWaitingEventDeliveries(deliveries.rows);
          }
          sources.push(source);
        }
        await client.query('INSERT INTO task_migration_fences (task_id) VALUES ($1)', [taskId]);
        for (const source of sources) {
          const row = migratedEntityRun(source);
          await client.query(
            `
          INSERT INTO ontahi_task_executions
            (id, status, created_at, actor_kind, actor_id, subject_type, subject_id,
             timer_due_at_ms, owner, epoch, revision, observation_sequence, lease_until, source)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, 0, 0, 0, 0, $9::jsonb)
        `,
            [
              row.id,
              row.status,
              row.createdAt,
              row.actorKind,
              row.actorId,
              row.subjectType,
              row.subjectId,
              row.timerDueAtMs,
              row.source,
            ],
          );
        }
        // PostgreSQL stores historical keys on run rows; prefer the one in the active unique index.
        const keys = await client.query<{
          admission_policy: string;
          admission_key: string;
          run_id: string;
        }>(
          `
        SELECT DISTINCT ON (admission_policy, admission_key) admission_policy, admission_key, run_id
        FROM ${legacyTable}
        WHERE task_id = $1 AND admission_key IS NOT NULL
        ORDER BY admission_policy, admission_key, (${taskAdmissionIndexPredicate}) DESC NULLS LAST,
          created_at DESC, run_id DESC
      `,
          [taskId],
        );
        for (const key of keys.rows)
          await client.query(
            'INSERT INTO ontahi_task_execution_admissions (id, run_id, revision) VALUES ($1, $2, 0)',
            [JSON.stringify([taskId, key.admission_policy, key.admission_key]), key.run_id],
          );
        await client.query(`DELETE FROM ${legacyTable} WHERE task_id = $1`, [taskId]);
      }),
  } satisfies Parameters<typeof verifyEntityTaskMigration>[0];
  await verifyEntityTaskMigration(pilot);
  await verifyEntityTaskWaitingEventMigration(pilot);
}
