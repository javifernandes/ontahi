import { ontahi } from '@ontahi/core/runtime/server';
import { verifyTaskStorageConformance } from '@ontahi/core/runtime/server/tasks';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Effect } from 'effect';
import { Pool } from 'pg';
import { expect, it } from 'vitest';

import { verifyEntityTaskStorageRestart } from '../../../sql/src/tasks/entity-storage-restart.test-support.js';
import {
  verifyEntityTaskInteraction,
  verifyEntityTaskTimer,
} from '../../../sql/src/tasks/entity-storage-waits.test-support.js';

import { createPostgresEntityTasks } from './index.js';

it('preserves TaskStorage and reopens PostgreSQL with fenced checkpoint recovery', async () => {
  const container = await new PostgreSqlContainer('postgres:17-alpine').start();
  const pools: Pool[] = [];
  const openPool = () => {
    const pool = new Pool({ connectionString: container.getConnectionUri(), max: 2 });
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
  } finally {
    try {
      await Promise.all(pools.map(pool => pool.end()));
    } finally {
      await container.stop();
    }
  }
}, 60_000);
