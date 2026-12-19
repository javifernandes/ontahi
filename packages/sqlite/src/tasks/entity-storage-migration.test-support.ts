import { createInProcessTaskRuntime, type TaskRunSource } from '@ontahi/core/runtime/server';
import { taskEventWaitSubscriptionId } from '@ontahi/core/runtime/server/tasks';
import { Cause, Effect, Exit } from 'effect';

import {
  migratedEntityRun,
  validateLegacyTransfer,
  verifyEntityTaskMigration,
  verifyEntityTaskWaitingEventMigration,
  validateWaitingEventDeliveries,
} from '../../../sql/src/tasks/entity-storage-migration.test-support.js';
import type { SqliteDataGraphDatabase } from '../data-graph/index.js';
import type { SqliteEventDatabase } from '../events/index.js';
import { transact } from '../transaction.js';

import {
  createSqliteEntityTasks,
  createSqliteTaskStorage,
  type SqliteTaskDatabase,
} from './index.js';

type Database = SqliteDataGraphDatabase & SqliteTaskDatabase & SqliteEventDatabase;

export const verifySqliteEntityTaskMigration = (open: () => Database) => {
  const legacy = createSqliteTaskStorage({ database: open() });
  const target = createSqliteEntityTasks({ database: open(), retainedEvents: true });
  const database = open();
  const run = Effect.runPromise;

  return runSqliteMigrationPilots({
    legacy,
    target,
    async runLegacy(task, ref, signal, declarations) {
      const loaded = await run(Effect.either(legacy.loadSource(ref)));
      if (loaded._tag === 'Left') {
        if (loaded.left.reason === 'task_run_not_found') return false;
        throw loaded.left;
      }
      const { status, runtime } = loaded.right;
      if (
        !runtime ||
        (status !== 'queued' &&
          status !== 'running' &&
          !(status === 'waiting' && loaded.right.checkpoint?.eventWait && declarations))
      )
        return false;
      const leaseRuntime = {
        ...runtime,
        executionLease: {
          token: 'legacy-sqlite-worker',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      };
      const claimed = await run(
        legacy.updateIfStatus!(
          ref,
          status,
          {
            status: status === 'waiting' ? 'waiting' : 'running',
            runtime: leaseRuntime,
          },
          { runtime, leaseState: 'available' },
        ),
      );
      if (!claimed) return false;
      const worker = createInProcessTaskRuntime({
        storage: legacy,
        deferExplicitExecution: true,
        events:
          declarations && target.eventRuntime
            ? { runtime: target.eventRuntime, declarations }
            : undefined,
      });
      worker.register?.(task);
      const result = await Effect.runPromiseExit(worker.runCheckpoint(ref), { signal });
      if (Exit.isSuccess(result)) {
        const snapshot = await run(legacy.getSnapshot(ref));
        await run(
          legacy.updateIfStatus!(
            ref,
            snapshot.status,
            { runtime: { ...leaseRuntime, executionLease: undefined } },
            { runtime: leaseRuntime, leaseState: 'live' },
          ),
        );
        return result.value;
      }
      if (signal.aborted) return false;
      throw Cause.squash(result.cause);
    },
    async expireStoppedLease(ref) {
      const { runtime } = await run(legacy.loadSource(ref));
      if (!runtime?.executionLease) throw new Error('Expected the stopped SQLite lease.');
      // The fixture has joined the stopped worker. Advance only its persisted lease deadline.
      await run(
        legacy.update(ref, {
          runtime: {
            ...runtime,
            executionLease: { ...runtime.executionLease, expiresAt: new Date(0).toISOString() },
          },
        }),
      );
    },
    failLegacyRetirement: async () => {
      database.exec(`
        CREATE TRIGGER fail_pilot_retirement BEFORE DELETE ON ontahi_task_runs
        WHEN EXISTS (
          SELECT 1 FROM ontahi_task_executions WHERE id = json_array(OLD.task_id, OLD.run_id)
        )
        BEGIN SELECT RAISE(ABORT, 'forced migration rollback'); END;
      `);
      return async () => database.exec('DROP TRIGGER fail_pilot_retirement');
    },
    migrate: async taskId =>
      transact(database, () => {
        database.exec(`
        CREATE TABLE IF NOT EXISTS task_migration_fences (task_id TEXT PRIMARY KEY);
        CREATE TRIGGER IF NOT EXISTS reject_legacy_task_after_migration
          BEFORE INSERT ON ontahi_task_runs
          WHEN EXISTS (SELECT 1 FROM task_migration_fences WHERE task_id = NEW.task_id)
          BEGIN SELECT RAISE(ABORT, 'Task namespace already migrated'); END;
      `);
        if (
          database
            .prepare('SELECT task_id FROM task_migration_fences WHERE task_id = ?')
            .all(taskId).length
        )
          return;
        const rows = database
          .prepare('SELECT source FROM ontahi_task_runs WHERE task_id = ?')
          .all(taskId) as { source: string }[];
        const sources = rows.map(row => JSON.parse(row.source) as TaskRunSource);
        const now = Date.now();
        for (const source of sources) {
          validateLegacyTransfer(source, now);
          const wait = source.checkpoint?.eventWait;
          if (wait)
            validateWaitingEventDeliveries(
              database
                .prepare('SELECT state FROM ontahi_event_deliveries WHERE subscription_id = ?')
                .all(taskEventWaitSubscriptionId(source, wait.id)) as { state: string }[],
            );

          if (source.status === 'running' && !source.runtime?.executionLease)
            throw new Error('Cannot establish ownership of an unleased running SQLite Task.');
        }
        database.prepare('INSERT INTO task_migration_fences (task_id) VALUES (?)').run(taskId);
        const insertRun = database.prepare(`
        INSERT INTO ontahi_task_executions
          (id, status, created_at, actor_kind, actor_id, subject_type, subject_id,
           timer_due_at_ms, owner, epoch, revision, observation_sequence, lease_until, source)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, 0, 0, ?)
      `);
        for (const source of sources) {
          const row = migratedEntityRun(source);
          insertRun.run(
            row.id,
            row.status,
            row.createdAt,
            row.actorKind,
            row.actorId,
            row.subjectType,
            row.subjectId,
            row.timerDueAtMs,
            row.source,
          );
        }
        const keys = database
          .prepare(`
        SELECT policy, admission_key, run_id FROM ontahi_task_admissions WHERE task_id = ?
      `)
          .all(taskId) as { policy: string; admission_key: string; run_id: string }[];
        const insertKey = database.prepare(
          'INSERT INTO ontahi_task_execution_admissions (id, run_id, revision) VALUES (?, ?, 0)',
        );
        for (const key of keys)
          insertKey.run(JSON.stringify([taskId, key.policy, key.admission_key]), key.run_id);
        database.prepare('DELETE FROM ontahi_task_admissions WHERE task_id = ?').run(taskId);
        database.prepare('DELETE FROM ontahi_task_runs WHERE task_id = ?').run(taskId);
      }),
  });
};

const runSqliteMigrationPilots = async (pilot: Parameters<typeof verifyEntityTaskMigration>[0]) => {
  await verifyEntityTaskMigration(pilot);
  await verifyEntityTaskWaitingEventMigration(pilot);
};
