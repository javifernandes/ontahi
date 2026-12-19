import { ontahi } from '@ontahi/core/runtime/server';
import { verifyTaskStorageConformance } from '@ontahi/core/runtime/server/tasks';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Effect } from 'effect';
import { Pool } from 'pg';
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

import { verifyPostgresEntityTaskMigration } from './entity-storage-migration.test-support.js';

import { createPostgresEntityTasks } from './index.js';

it('preserves TaskStorage and reopens PostgreSQL with fenced checkpoint recovery', async () => {
  const container = await new PostgreSqlContainer('postgres:17-alpine').start();
  const pools: Pool[] = [];
  const disconnected: Promise<void>[] = [];
  const openPool = () => {
    const pool = new Pool({ connectionString: container.getConnectionUri(), max: 2 });
    pool.on('connect', client =>
      disconnected.push(new Promise(resolve => client.once('end', resolve))),
    );
    pools.push(pool);
    return pool;
  };
  try {
    const control = async () => {
      const binding = await createPostgresEntityTasks({ pool: openPool() });
      ontahi({ storage: binding.storage, entities: [binding.entity], tasks: binding.tasks });
      return binding.tasks.storage;
    };
    const [first, second] = await Promise.all([control(), control()]);
    let calls = 0;
    await verifyTaskStorageConformance({ createStorage: () => (calls++ ? second : first) });

    const ref = { taskId: 'EntityStorage.concurrentPatch', runId: 'first' };
    const creations = await Promise.all(
      [first, second].map(storage => Effect.runPromise(Effect.either(storage.create(ref)))),
    );
    expect(creations.filter(result => result._tag === 'Right')).toHaveLength(1);
    expect(creations.find(result => result._tag === 'Left')).toMatchObject({
      left: { reason: 'task_run_already_exists' },
    });
    await Promise.all([
      Effect.runPromise(first.update(ref, { progress: { phase: 'calculating' } })),
      Effect.runPromise(second.update(ref, { progress: { percent: 50 } })),
    ]);
    expect(await Effect.runPromise(first.getSnapshot(ref))).toMatchObject({
      progress: { phase: 'calculating', percent: 50 },
    });

    await verifyEntityTaskStorageRestart(options =>
      createPostgresEntityTasks({ pool: openPool(), ...options }),
    );
    await verifyEntityTaskStorageRestart(
      options => createPostgresEntityTasks({ pool: openPool(), ...options }),
      'renewal',
    );
    await verifyEntityTaskInteraction(options =>
      createPostgresEntityTasks({ pool: openPool(), ...options }),
    );
    await verifyEntityTaskTimer(options =>
      createPostgresEntityTasks({ pool: openPool(), ...options }),
    );
    const faultPool = openPool();
    await verifyEntityTaskRetainedEvent(
      options => createPostgresEntityTasks({ pool: openPool(), retainedEvents: true, ...options }),
      async () => {
        await faultPool.query(`
          CREATE FUNCTION fail_event_consumption() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF EXISTS (
              SELECT 1 FROM ontahi_event_deliveries
               WHERE subscription_id = NEW.subscription_id AND state = 'acknowledged'
            ) AND EXISTS (
              SELECT 1 FROM ontahi_task_executions
               WHERE status = 'running' AND source -> 'checkpoint' ->> 'eventSettled' = 'true'
            ) THEN
              RAISE EXCEPTION 'forced event consumption rollback';
            END IF;
            RETURN NEW;
          END
          $$;
          CREATE TRIGGER fail_event_consumption BEFORE UPDATE OF active ON ontahi_event_subscriptions
          FOR EACH ROW WHEN (NOT NEW.active) EXECUTE FUNCTION fail_event_consumption();
        `);
        return async () => {
          await faultPool.query(`
            DROP TRIGGER fail_event_consumption ON ontahi_event_subscriptions;
            DROP FUNCTION fail_event_consumption();
          `);
        };
      },
    );
    await faultPool.query(createAtomicOrderTable);
    await verifyAtomicEventPublication(
      () => createPostgresEntityTasks({ pool: openPool(), retainedEvents: true }),
      async () => {
        await faultPool.query(`
          CREATE FUNCTION fail_order_event() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF EXISTS (SELECT 1 FROM atomic_event_orders WHERE id = NEW.payload ->> 'orderId') THEN
              RAISE EXCEPTION 'forced Event publication failure';
            END IF;
            RETURN NEW;
          END
          $$;
          CREATE TRIGGER fail_order_event AFTER INSERT ON ontahi_event_occurrences
          FOR EACH ROW WHEN (NEW.payload ->> 'orderId' IN ('event-fails', 'event-fails-handled'))
          EXECUTE FUNCTION fail_order_event();
        `);
        return async () => {
          await faultPool.query(`
            DROP TRIGGER fail_order_event ON ontahi_event_occurrences;
            DROP FUNCTION fail_order_event();
          `);
        };
      },
      'rollback',
    );
    await verifyEntityTaskAdmission(() => createPostgresEntityTasks({ pool: openPool() }));
    await verifyEntityTaskObservation(() => createPostgresEntityTasks({ pool: openPool() }));
    await verifyPostgresEntityTaskMigration(openPool());
  } finally {
    try {
      await Promise.all(pools.map(pool => pool.end()));
      await Promise.all(disconnected);
    } finally {
      await container.stop();
    }
  }
}, 60_000);
