import { createInProcessTaskRuntime, type TaskRunCreateInput } from '@ontahi/core/runtime/server';
import { taskEventWaitSubscriptionId, toTaskFailure } from '@ontahi/core/runtime/server/tasks';
import { Cause, Effect, Exit } from 'effect';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';

import {
  migratedEntityRun,
  validateLegacyTransfer,
  validateWaitingEventDeliveries,
  verifyEntityTaskMigration,
  verifyEntityTaskWaitingEventMigration,
} from '../../../sql/src/tasks/entity-storage-migration.test-support.js';
import { prepareMysqlEventRuntime } from '../events/runtime.js';

import {
  createMysqlEntityTasks,
  createMysqlTaskSchemaSql,
  createMysqlTaskStorage,
} from './index.js';

export async function verifyMysqlEntityTaskMigration(pool: Pool) {
  const tables = { runs: 'pilot_legacy_task_runs' };
  const run = Effect.runPromise;
  for (const statement of createMysqlTaskSchemaSql(tables)) await pool.query(statement);

  // Legacy MySQL supplies persistence only. The pilot supplies a namespace gate,
  // admission mappings and a cooperative worker around that real storage.
  await pool.query(`
    CREATE TABLE pilot_task_namespaces (
      task_id varchar(255) PRIMARY KEY, migrated boolean NOT NULL DEFAULT false
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin
  `);
  await pool.query(`
    CREATE TABLE pilot_task_admissions (
      task_id varchar(255), policy varchar(32), admission_key varchar(255), run_id varchar(255) NOT NULL,
      PRIMARY KEY (task_id, policy, admission_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin
  `);
  await pool.query(`
    CREATE TRIGGER reject_legacy_task_after_migration BEFORE INSERT ON pilot_legacy_task_runs
    FOR EACH ROW
    BEGIN
      DECLARE retired boolean;
      INSERT INTO pilot_task_namespaces (task_id) VALUES (NEW.task_id)
        ON DUPLICATE KEY UPDATE migrated = migrated;
      SELECT migrated INTO retired FROM pilot_task_namespaces WHERE task_id = NEW.task_id FOR UPDATE;
      IF retired THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Task namespace already migrated';
      END IF;
    END
  `);
  const target = await createMysqlEntityTasks({ pool, retainedEvents: true });
  const { writer } = prepareMysqlEventRuntime({ pool });
  const lockNamespace = async (client: PoolConnection, taskId: string) => {
    await client.query(
      `INSERT INTO pilot_task_namespaces (task_id) VALUES (?)
       ON DUPLICATE KEY UPDATE migrated = migrated`,
      [taskId],
    );
    const [rows] = await client.query<(RowDataPacket & { migrated: number })[]>(
      'SELECT migrated FROM pilot_task_namespaces WHERE task_id = ? FOR UPDATE',
      [taskId],
    );
    return Boolean(rows[0].migrated);
  };
  const onConnection = (client: PoolConnection) => createMysqlTaskStorage({ pool: client, tables });
  const createCheckpointRun = (
    storage: ReturnType<typeof onConnection>,
    input: TaskRunCreateInput,
  ) =>
    storage
      .create(input)
      .pipe(
        Effect.flatMap(source =>
          input.checkpoint
            ? storage
                .update(input, { checkpoint: input.checkpoint })
                .pipe(Effect.zipRight(storage.loadSource(input)))
            : Effect.succeed(source),
        ),
      );
  const legacy: Parameters<typeof verifyEntityTaskMigration>[0]['legacy'] = {
    ...createMysqlTaskStorage({ pool, tables }),
    create: input =>
      Effect.tryPromise({
        try: () => writer(client => run(createCheckpointRun(onConnection(client), input))),
        catch: toTaskFailure,
      }),
    admit: (input, admission) =>
      Effect.tryPromise({
        try: () =>
          writer(async client => {
            if (await lockNamespace(client, input.taskId))
              throw new Error('Task namespace already migrated');
            const storage = onConnection(client);
            const parameters = [input.taskId, admission.policy, admission.key];
            const [keys] = await client.query<(RowDataPacket & { run_id: string })[]>(
              'SELECT run_id FROM pilot_task_admissions WHERE task_id = ? AND policy = ? AND admission_key = ?',
              parameters,
            );
            if (keys[0]) {
              const source = await run(
                storage.loadSource({ taskId: input.taskId, runId: keys[0].run_id }),
              );
              if (
                ['queued', 'running', 'waiting'].includes(source.status) ||
                ((source.status === 'failed' || source.status === 'cancelled') &&
                  source.error?.code === 'task_effect_outcome_ambiguous') ||
                (admission.policy === 'skip-if-completed' && source.status === 'completed')
              )
                return { created: false, source };
            }
            const source = await run(createCheckpointRun(storage, input));
            await client.query(
              `INSERT INTO pilot_task_admissions (task_id, policy, admission_key, run_id)
               VALUES (?, ?, ?, ?) AS proposed ON DUPLICATE KEY UPDATE run_id = proposed.run_id`,
              [...parameters, input.runId],
            );
            return { created: true, source };
          }),
        catch: toTaskFailure,
      }),
  };

  const activeLegacyWorkers = new Set<string>();
  const pilot = {
    legacy,
    target,
    async runLegacy(task, ref, signal, declarations) {
      const lease = await writer(async client => {
        if ((await lockNamespace(client, ref.taskId)) || activeLegacyWorkers.has(ref.taskId))
          return undefined;
        const storage = onConnection(client);
        const loaded = await run(Effect.either(storage.loadSource(ref)));
        if (loaded._tag === 'Left') {
          if (loaded.left.reason === 'task_run_not_found') return undefined;
          throw loaded.left;
        }
        const { status, runtime, checkpoint } = loaded.right;
        if (
          !runtime ||
          (runtime.executionLease && Date.parse(runtime.executionLease.expiresAt) > Date.now()) ||
          (status !== 'queued' &&
            status !== 'running' &&
            !(status === 'waiting' && checkpoint?.eventWait && declarations))
        )
          return undefined;
        const leasedRuntime = {
          ...runtime,
          executionLease: {
            token: crypto.randomUUID(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          },
        };
        await run(
          storage.update(ref, {
            status: status === 'waiting' ? status : 'running',
            runtime: leasedRuntime,
          }),
        );
        activeLegacyWorkers.add(ref.taskId);
        return leasedRuntime.executionLease.token;
      });
      if (!lease) return false;
      try {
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
        if (Exit.isFailure(result)) {
          if (signal.aborted) return false;
          throw Cause.squash(result.cause);
        }
        await writer(async client => {
          if (await lockNamespace(client, ref.taskId)) return;
          const storage = onConnection(client);
          const { runtime } = await run(storage.loadSource(ref));
          if (runtime?.executionLease?.token === lease) {
            await run(storage.update(ref, { runtime: { ...runtime, executionLease: undefined } }));
          }
        });
        return result.value;
      } finally {
        activeLegacyWorkers.delete(ref.taskId);
      }
    },
    async expireStoppedLease(ref) {
      const { runtime } = await run(legacy.loadSource(ref));
      if (!runtime?.executionLease) throw new Error('Expected the stopped MySQL fixture lease.');
      await run(
        legacy.update(ref, {
          runtime: {
            ...runtime,
            executionLease: { ...runtime.executionLease, expiresAt: new Date(0).toISOString() },
          },
        }),
      );
    },
    async failLegacyRetirement() {
      await pool.query(`
        CREATE TRIGGER fail_pilot_retirement BEFORE DELETE ON pilot_legacy_task_runs
        FOR EACH ROW
        BEGIN
          IF EXISTS (
            SELECT 1 FROM ontahi_task_executions
            WHERE source->>'$.taskId' = OLD.task_id AND source->>'$.runId' = OLD.run_id
          ) THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'forced migration rollback';
          END IF;
        END
      `);
      return async () => {
        await pool.query('DROP TRIGGER fail_pilot_retirement');
      };
    },
    migrate: taskId =>
      writer(async client => {
        if (await lockNamespace(client, taskId)) return;
        if (activeLegacyWorkers.has(taskId))
          throw new Error('A live legacy lease prevents migration.');
        const [rows] = await client.query<(RowDataPacket & { run_id: string })[]>(
          'SELECT run_id FROM pilot_legacy_task_runs WHERE task_id = ? FOR UPDATE',
          [taskId],
        );
        const storage = onConnection(client);
        for (const { run_id: runId } of rows) {
          const source = await run(storage.loadSource({ taskId, runId }));
          validateLegacyTransfer(source, Date.now());
          if (source.status === 'running' && !source.runtime?.executionLease)
            throw new Error('Cannot establish ownership of an unleased running MySQL Task.');
          const wait = source.checkpoint?.eventWait;
          if (wait) {
            const [deliveries] = await client.query<(RowDataPacket & { state: string })[]>(
              'SELECT state FROM ontahi_event_deliveries WHERE subscription_id = ? FOR UPDATE',
              [taskEventWaitSubscriptionId(source, wait.id)],
            );
            validateWaitingEventDeliveries(deliveries);
          }
          const row = migratedEntityRun(source);
          await client.query(
            `INSERT INTO ontahi_task_executions
            (id, status, created_at, actor_kind, actor_id, subject_type, subject_id,
             timer_due_at_ms, owner, epoch, revision, observation_sequence, lease_until, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, 0, 0, ?)`,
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
        const [keys] = await client.query<
          (RowDataPacket & { policy: string; admission_key: string; run_id: string })[]
        >('SELECT policy, admission_key, run_id FROM pilot_task_admissions WHERE task_id = ?', [
          taskId,
        ]);
        for (const key of keys) {
          await client.query(
            'INSERT INTO ontahi_task_execution_admissions (id, run_id, revision) VALUES (?, ?, 0)',
            [JSON.stringify([taskId, key.policy, key.admission_key]), key.run_id],
          );
        }
        await client.query('DELETE FROM pilot_task_admissions WHERE task_id = ?', [taskId]);
        await client.query('DELETE FROM pilot_legacy_task_runs WHERE task_id = ?', [taskId]);
        await client.query('UPDATE pilot_task_namespaces SET migrated = true WHERE task_id = ?', [
          taskId,
        ]);
      }),
  } satisfies Parameters<typeof verifyEntityTaskMigration>[0];
  await verifyEntityTaskMigration(pilot);
  await verifyEntityTaskWaitingEventMigration(pilot);
}
