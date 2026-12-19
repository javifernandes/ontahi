import { ontahi } from '@ontahi/core/runtime/server';
import { verifyTaskStorageConformance } from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';
import { expect, it } from 'vitest';

import { verifyAtomicEventPublication } from '../../../sql/src/tasks/atomic-event-publication.test-support.js';
import { verifyEntityTaskAdmission } from '../../../sql/src/tasks/entity-storage-admission.test-support.js';
import { verifyEntityTaskObservation } from '../../../sql/src/tasks/entity-storage-observation.test-support.js';
import { verifyEntityTaskStorageRestart } from '../../../sql/src/tasks/entity-storage-restart.test-support.js';
import {
  verifyEntityTaskInteraction,
  verifyEntityTaskRetainedEvent,
  verifyEntityTaskTimer,
} from '../../../sql/src/tasks/entity-storage-waits.test-support.js';
import { startMysqlTestDatabase } from '../data-graph/mysql.test-support.js';

import { verifyMysqlEntityTaskMigration } from './entity-storage-migration.test-support.js';

import { createMysqlEntityTasks } from './index.js';

it('runs the shared Entity-backed TaskStorage contract on MySQL', async () => {
  const { pool, close } = await startMysqlTestDatabase({ isolated: true });
  try {
    const control = async () => {
      const binding = await createMysqlEntityTasks({ pool });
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

    await verifyEntityTaskStorageRestart(options => createMysqlEntityTasks({ pool, ...options }));
    await verifyEntityTaskStorageRestart(
      options => createMysqlEntityTasks({ pool, ...options }),
      'renewal',
    );
    await verifyEntityTaskInteraction(options => createMysqlEntityTasks({ pool, ...options }));
    await verifyEntityTaskTimer(options => createMysqlEntityTasks({ pool, ...options }));
    await verifyEntityTaskRetainedEvent(
      options => createMysqlEntityTasks({ pool, retainedEvents: true, ...options }),
      async () => {
        await pool.query(`
          CREATE TRIGGER fail_event_consumption BEFORE UPDATE ON ontahi_event_subscriptions
          FOR EACH ROW
          BEGIN
            IF NOT NEW.active AND EXISTS (
              SELECT 1 FROM ontahi_event_deliveries
               WHERE subscription_id = NEW.subscription_id AND state = 'acknowledged'
            ) AND EXISTS (
              SELECT 1 FROM ontahi_task_executions
               WHERE status = 'running'
                 AND JSON_UNQUOTE(JSON_EXTRACT(source, '$.checkpoint.eventSettled')) = 'true'
            ) THEN
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'forced event consumption rollback';
            END IF;
          END
        `);
        return async () => {
          await pool.query('DROP TRIGGER fail_event_consumption');
        };
      },
    );
    await pool.query('CREATE TABLE atomic_event_orders (id varchar(255) PRIMARY KEY)');
    await verifyAtomicEventPublication(
      () => createMysqlEntityTasks({ pool, retainedEvents: true }),
      async () => {
        await pool.query(`
          CREATE TRIGGER fail_order_event BEFORE INSERT ON ontahi_event_deliveries
          FOR EACH ROW
          BEGIN
            IF EXISTS (
              SELECT 1 FROM ontahi_event_occurrences
              WHERE occurrence_id = NEW.occurrence_id
                AND payload->>'$.orderId' IN ('event-fails', 'event-fails-handled')
            ) THEN
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'forced Event publication failure';
            END IF;
          END
        `);
        return async () => {
          await pool.query('DROP TRIGGER fail_order_event');
        };
      },
      true,
    );
    await verifyEntityTaskAdmission(() => createMysqlEntityTasks({ pool }));
    await verifyEntityTaskObservation(() => createMysqlEntityTasks({ pool }));
    await verifyMysqlEntityTaskMigration(pool);
  } finally {
    await close();
  }
}, 180_000);
