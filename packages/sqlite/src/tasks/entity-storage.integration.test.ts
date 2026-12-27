import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { defineTask, ontahi } from '@ontahi/core/runtime/server';
import { verifyTaskStorageConformance } from '@ontahi/core/runtime/server/tasks';
import { entityHostTaskRuntimeName } from '@ontahi/sql/tasks/persistence';
import { Chunk, Deferred, Effect, Stream } from 'effect';
import { expect, it } from 'vitest';

import {
  createAtomicOrderTable,
  verifyAtomicEventPublication,
} from '../../../sql/src/tasks/atomic-event-publication.test-support.js';
import { verifyEntityTaskAdmission } from '../../../sql/src/tasks/entity-storage-admission.test-support.js';
import { verifyEntityTaskObservation } from '../../../sql/src/tasks/entity-storage-observation.test-support.js';
import { verifyEntityTaskStorageRestart } from '../../../sql/src/tasks/entity-storage-restart.test-support.js';
import {
  verifyEntityTaskInteraction,
  verifyEntityTaskRetainedEvent,
  verifyEntityTaskTimer,
} from '../../../sql/src/tasks/entity-storage-waits.test-support.js';
import type { SqliteDataGraphDatabase } from '../data-graph/index.js';
import type { SqliteEventDatabase } from '../events/index.js';

import { createSqliteEntityTaskPersistence } from './entity-persistence.js';
import { verifySqliteEntityTaskMigration } from './entity-storage-migration.test-support.js';

import { createSqliteEntityTasks } from './index.js';

type Database = SqliteDataGraphDatabase & SqliteEventDatabase & { close(): void };
const native = process.getBuiltinModule('node:sqlite') as
  | { DatabaseSync: new (filename: string) => Database }
  | undefined;

const withDatabase = async (test: (open: () => Database) => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-entity-tasks-'));
  const connections: Database[] = [];
  try {
    await test(() => {
      const database = new native!.DatabaseSync(join(dir, 'app.sqlite'));
      connections.push(database);
      return database;
    });
  } finally {
    for (const database of connections) database.close();
    await rm(dir, { recursive: true, force: true });
  }
};

it.skipIf(!native)('preserves the existing TaskStorage persistence contract', () =>
  withDatabase(async open => {
    await verifyTaskStorageConformance({
      createStorage: () => {
        const backend = createSqliteEntityTasks({ database: open() });
        ontahi({ storage: backend.storage, entities: [backend.entity], tasks: backend.tasks });
        return backend.tasks.storage;
      },
    });
  }),
);

it.skipIf(!native)('provides the TaskStorage contract without a server executor', () =>
  withDatabase(open =>
    verifyTaskStorageConformance({
      createStorage: () => createSqliteEntityTaskPersistence({ database: open() }).control,
    }),
  ),
);

it.skipIf(!native)('rolls back SQLite task schema changes on initialization failure', () =>
  withDatabase(async open => {
    const database = open();
    database.exec('CREATE TABLE ontahi_task_executions (id TEXT PRIMARY KEY)');
    expect(() => createSqliteEntityTaskPersistence({ database })).toThrow(/status/);
    expect(
      database.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'ontahi_task_%'").all(),
    ).toEqual([{ name: 'ontahi_task_executions' }]);
    database.exec('DROP TABLE ontahi_task_executions');
    expect(() => createSqliteEntityTaskPersistence({ database })).not.toThrow();
  }),
);

it.skipIf(!native)(
  'marks an expired host execution for reconciliation without replaying its effects',
  () =>
    withDatabase(async open => {
      let clock = 100;
      const first = createSqliteEntityTasks({
        database: open(),
        now: () => clock,
        leaseMs: 30_000,
      });
      const second = createSqliteEntityTasks({
        database: open(),
        now: () => clock,
        leaseMs: 30_000,
      });
      for (const binding of [first, second])
        ontahi({ storage: binding.storage, entities: [binding.entity], tasks: binding.tasks });

      const started = await Effect.runPromise(Deferred.make<void>());
      const finish = await Effect.runPromise(Deferred.make<string>());
      let executions = 0;
      const task = defineTask({
        id: 'Fixture.hostOnly',
        run: () =>
          Effect.gen(function* () {
            executions += 1;
            yield* Deferred.succeed(started, undefined);
            return yield* Deferred.await(finish);
          }),
      });
      const runtime = first.tasks.executor!.createRuntime(first.tasks.storage);
      const ref = await Effect.runPromise(runtime.start(task, {}));
      try {
        await Effect.runPromise(Deferred.await(started).pipe(Effect.timeout('5 seconds')));
        clock = 30_099;
        await expect(Effect.runPromise(second.runNextCheckpoint())).resolves.toBeUndefined();
        expect(await Effect.runPromise(runtime.getSnapshot(ref))).toMatchObject({
          status: 'running',
        });
        clock = 30_100;
        const results = await Promise.all(
          [first, second].map(binding => Effect.runPromise(binding.runNextCheckpoint())),
        );
        expect(results.filter(Boolean)).toEqual([{ taskId: ref.taskId, runId: ref.runId }]);
        const failed = await Effect.runPromise(
          runtime.observe!(ref).pipe(Stream.take(1), Stream.runCollect),
        );
        expect(Chunk.toReadonlyArray(failed)).toMatchObject([
          { status: 'failed', error: { code: 'task_effect_outcome_ambiguous' } },
        ]);
        await expect(
          Effect.runPromise(
            first.checkpointPersistence.write(
              ref,
              { id: JSON.stringify([ref.taskId, ref.runId]), epoch: 1 },
              { status: 'completed', result: 'late' },
            ),
          ),
        ).rejects.toThrow(/lease/i);
        await Effect.runPromise(Deferred.succeed(finish, 'late'));
        await expect(Effect.runPromise(second.runNextCheckpoint())).resolves.toBeUndefined();
        expect(executions).toBe(1);
        expect(await Effect.runPromise(runtime.getSnapshot(ref))).toMatchObject({
          status: 'failed',
        });
      } finally {
        await Effect.runPromise(Deferred.succeed(finish, 'cleanup'));
      }
    }),
);

it.skipIf(!native)('keeps a queued host execution reserved for its admitting host', () =>
  withDatabase(async open => {
    const options = { now: () => 100, leaseMs: 30_000 };
    const owner = createSqliteEntityTaskPersistence({ database: open(), ...options });
    const contender = createSqliteEntityTaskPersistence({ database: open(), ...options });
    const ref = { taskId: 'Fixture.hostOnly', runId: 'queued' };
    await Effect.runPromise(
      owner.control.create({
        ...ref,
        runtime: { name: entityHostTaskRuntimeName },
      }),
    );
    await expect(Effect.runPromise(contender.claimHostExecution(ref))).rejects.toThrow(/lease/i);
    const claim = await Effect.runPromise(owner.claimHostExecution(ref));
    expect(claim?.lease).toBeDefined();
    await Effect.runPromise(
      owner.checkpointPersistence.write(ref, claim!.lease!, { status: 'running' }),
    );
    await expect(Effect.runPromise(owner.claimHostExecution(ref))).rejects.toThrow(/lease/i);
  }),
);

it.skipIf(!native)('consumes only the due Timer of the registered provider run', () =>
  withDatabase(async open => {
    let clock = 100;
    const storage = createSqliteEntityTaskPersistence({
      database: open(),
      now: () => clock,
    }).control;
    const ref = { taskId: 'Fixture.externalTimer', runId: 'timer' };
    const checkpoint = { version: 1 as const, state: { step: 'finish' } };
    const continuation = { ...checkpoint, timerResume: true as const };
    await Effect.runPromise(storage.create({ ...ref, runtime: { name: 'langgraph' } }));
    await Effect.runPromise(
      storage.update(ref, {
        status: 'waiting',
        checkpoint: { ...checkpoint, timer: { id: 'wake', dueAtMs: 101 } },
      }),
    );
    const discover = (name: string, taskId: string) =>
      Effect.runPromise(storage.listRunnableTimers(name, [taskId]));
    const claim = (timerId: string) =>
      Effect.runPromise(storage.claimTimer!(ref, timerId, continuation));
    await expect(discover('langgraph', ref.taskId)).resolves.toEqual([]);
    await expect(claim('wake')).resolves.toBeUndefined();

    clock = 101;
    await expect(discover('other', ref.taskId)).resolves.toEqual([]);
    await expect(discover('langgraph', 'Fixture.other')).resolves.toEqual([]);
    await expect(discover('langgraph', ref.taskId)).resolves.toEqual([{ ...ref, timerId: 'wake' }]);
    await expect(claim('stale')).resolves.toBeUndefined();
    await expect(claim('wake')).resolves.toMatchObject({ ...ref, status: 'running' });
    await expect(claim('wake')).resolves.toBeUndefined();
    await expect(discover('langgraph', ref.taskId)).resolves.toEqual([ref]);
    await expect(Effect.runPromise(storage.loadSource(ref))).resolves.toMatchObject({
      checkpoint: continuation,
    });
  }),
);

it.skipIf(!native)('reopens runs created before revision and observation columns', () =>
  withDatabase(async open => {
    const database = open();
    const original = createSqliteEntityTasks({ database });
    ontahi({ storage: original.storage, entities: [original.entity], tasks: original.tasks });
    const ref = { taskId: 'Migration.checkpoint', runId: 'existing' };
    const checkpoint = { version: 1 as const, state: { step: 'finish' } };
    await Effect.runPromise(original.tasks.storage.create({ ...ref, checkpoint }));
    database.exec(`
      DROP TABLE ontahi_task_execution_observations;
      DROP TABLE ontahi_task_execution_admissions;
      ALTER TABLE ontahi_task_executions DROP COLUMN observation_sequence;
      ALTER TABLE ontahi_task_executions DROP COLUMN revision;
    `);

    const reopened = createSqliteEntityTasks({ database: open() });
    ontahi({ storage: reopened.storage, entities: [reopened.entity], tasks: reopened.tasks });
    await Effect.runPromise(reopened.tasks.storage.update(ref, { status: 'running' }));
    await expect(Effect.runPromise(reopened.tasks.storage.loadSource(ref))).resolves.toMatchObject({
      status: 'running',
      checkpoint,
    });
  }),
);

it.skipIf(!native)('reopens the SQLite default storage and fences late durable completion', () =>
  withDatabase(open =>
    verifyEntityTaskStorageRestart(options =>
      createSqliteEntityTasks({ database: open(), ...options }),
    ),
  ),
);

it.skipIf(!native)('renews a long SQLite run and recovers it after the worker stops', () =>
  withDatabase(open =>
    verifyEntityTaskStorageRestart(
      options => createSqliteEntityTasks({ database: open(), ...options }),
      'renewal',
    ),
  ),
);

it.skipIf(!native)('resumes a SQLite Durable Operation after competing Interaction responses', () =>
  withDatabase(open =>
    verifyEntityTaskInteraction(options =>
      createSqliteEntityTasks({ database: open(), ...options }),
    ),
  ),
);

it.skipIf(!native)(
  'consumes a due SQLite timer once and recovers its interrupted continuation',
  () =>
    withDatabase(open =>
      verifyEntityTaskTimer(options => createSqliteEntityTasks({ database: open(), ...options })),
    ),
);

it.skipIf(!native)('commits a SQLite retained Event acknowledgement with its task checkpoint', () =>
  withDatabase(open => {
    const faultDatabase = open();
    return verifyEntityTaskRetainedEvent(
      options => createSqliteEntityTasks({ database: open(), retainedEvents: true, ...options }),
      async () => {
        faultDatabase.exec(`
          CREATE TRIGGER fail_event_consumption BEFORE UPDATE OF active ON ontahi_event_subscriptions
          WHEN NEW.active = 0 AND EXISTS (
            SELECT 1 FROM ontahi_event_deliveries WHERE subscription_id = NEW.id AND state = 'acknowledged'
          ) AND EXISTS (
            SELECT 1 FROM ontahi_task_executions
             WHERE status = 'running' AND json_extract(source, '$.checkpoint.eventSettled') = 1
          )
          BEGIN SELECT RAISE(ABORT, 'forced event consumption rollback'); END;
        `);
        return async () => faultDatabase.exec('DROP TRIGGER fail_event_consumption');
      },
    );
  }),
);

it.skipIf(!native)('commits a business write and its retained Event together in SQLite', () =>
  withDatabase(open => {
    const database = open();
    database.exec(createAtomicOrderTable);
    return verifyAtomicEventPublication(
      () => createSqliteEntityTasks({ database: open(), retainedEvents: true }),
      async () => {
        database.exec(`
          CREATE TRIGGER fail_order_event BEFORE INSERT ON ontahi_event_deliveries
          WHEN EXISTS (
            SELECT 1 FROM ontahi_event_occurrences WHERE sequence = NEW.occurrence_sequence
              AND json_extract(occurrence, '$.payload.orderId') IN ('event-fails', 'event-fails-handled')
          )
          BEGIN SELECT RAISE(ABORT, 'forced Event publication failure'); END;
          CREATE TRIGGER end_order_transaction BEFORE INSERT ON ontahi_event_occurrences
          WHEN json_extract(NEW.occurrence, '$.payload.orderId') = 'event-ends-transaction'
          BEGIN SELECT RAISE(ROLLBACK, 'forced outer transaction rollback'); END;
        `);
        return async () =>
          database.exec('DROP TRIGGER fail_order_event; DROP TRIGGER end_order_transaction');
      },
      'savepoint-and-outer-rollback',
    );
  }),
);

it.skipIf(!native)(
  'inspects retained deliveries while a separate SQLite connection holds a writer lock',
  () =>
    withDatabase(async open => {
      const writer = open();
      const observer = createSqliteEntityTasks({ database: open(), retainedEvents: true });
      writer.exec('BEGIN IMMEDIATE');
      try {
        await expect(
          observer.eventRuntime!.deliveryInspection!.inspect('unknown', { limit: 1 }),
        ).resolves.toEqual([]);
      } finally {
        writer.exec('ROLLBACK');
      }
    }),
);

it.skipIf(!native)('admits concurrent Durable Operations idempotently in SQLite', () =>
  withDatabase(open =>
    verifyEntityTaskAdmission(() => createSqliteEntityTasks({ database: open() })),
  ),
);

it.skipIf(!native)(
  'observes ordered SQLite task snapshots across hosts',
  () =>
    withDatabase(open =>
      verifyEntityTaskObservation(() => createSqliteEntityTasks({ database: open() })),
    ),
  20_000,
);

it.skipIf(!native)('moves a leased SQLite task namespace and preserves admission', () =>
  withDatabase(verifySqliteEntityTaskMigration),
);
