import { readdir, readFile } from 'node:fs/promises';

import { ontahi } from '@ontahi/core/runtime/server';
import { createPostgresEntityTasks } from '@ontahi/postgres/tasks';
import { langGraphTasks } from '@ontahi/runtime-langgraph';
import { Effect } from 'effect';
import { Pool } from 'pg';
import { GenericContainer, Wait } from 'testcontainers';
import { expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.TODO_AUTH_MODE = 'disabled';
});

import { Tag, TodoItem, TodoItemSchedule, TodoList } from './todo.js';

it('resumes an Entity-backed Todo approval after replacing the LangGraph host', async () => {
  const container = await new GenericContainer('postgres:17-alpine')
    .withEnvironment({ POSTGRES_PASSWORD: 'fixture', POSTGRES_DB: 'todo_restart' })
    .withExposedPorts(5432)
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start();
  const pools = new Set<Pool>();
  const openPool = () => {
    const pool = new Pool({
      host: container.getHost(),
      port: container.getMappedPort(5432),
      database: 'todo_restart',
      user: 'postgres',
      password: 'fixture',
    });
    pools.add(pool);
    return pool;
  };
  const openHost = async (pool: Pool) => {
    const binding = await createPostgresEntityTasks({ pool });
    const storage = binding.tasks.storage;
    const app = ontahi({
      storage: binding.storage,
      tasks: langGraphTasks({ storage }),
      entities: [TodoList, TodoItem, TodoItemSchedule, Tag, binding.entity],
    });
    return { app, storage };
  };
  const firstPool = openPool();
  try {
    const directory = new URL('../migrations/', import.meta.url);
    const migrations = (await readdir(directory)).filter(file => file.endsWith('.sql')).sort();
    for (const file of migrations) {
      await firstPool.query(await readFile(new URL(file, directory), 'utf8'));
    }
    await firstPool.query(`
      INSERT INTO todo_lists (id, name, color) VALUES ('garage', 'Garage', '#f5ddd5');
      INSERT INTO todo_items (id, list_id, title, completed)
      VALUES ('door', 'garage', 'Fix the door', false);
    `);
    const first = await openHost(firstPool);
    const started = await TodoItem.deleteFromNamedList({ listName: 'Garage' });
    if (!started.ok) throw new Error('Expected the Todo Operation to start.');
    const { taskId, runId } = started.value;
    const ref = { taskId, runId };
    await vi.waitFor(
      async () => {
        const source = await Effect.runPromise(first.storage.loadSource(ref));
        expect(source).toMatchObject({
          ...ref,
          status: 'waiting',
          checkpoint: { interaction: { id: 'approve-delete-items' } },
        });
        expect(source.runtime?.executionLease).toBeUndefined();
      },
      { timeout: 10_000 },
    );
    await firstPool.end();
    pools.delete(firstPool);

    const restartedPool = openPool();
    const restarted = await openHost(restartedPool);
    await expect(restarted.app.getTaskSnapshot(ref)).resolves.toMatchObject({
      ...ref,
      status: 'waiting',
      interaction: { id: 'approve-delete-items' },
    });
    const contender = await openHost(openPool());
    const approve = (host: typeof restarted) =>
      Effect.runPromise(
        host.app.app.task.respondToInteraction(
          ref,
          { interactionId: 'approve-delete-items', decision: 'approve' },
          { actor: { kind: 'system' } },
        ),
      );
    const results = await Promise.allSettled([approve(restarted), approve(contender)]);
    expect(results.some(result => result.status === 'fulfilled')).toBe(true);
    await vi.waitFor(
      async () => {
        const source = await Effect.runPromise(restarted.storage.loadSource(ref));
        if (source.error) throw new Error(JSON.stringify(source.error));
        expect(source).toMatchObject({
          ...ref,
          status: 'completed',
          result: { deleted: 1, rejected: false },
        });
        expect(source.runtime?.executionLease).toBeUndefined();
      },
      { timeout: 10_000 },
    );
    expect((await restartedPool.query('SELECT id FROM todo_items')).rows).toEqual([]);
    const observations = await restartedPool.query<{ count: string }>(
      `
      SELECT COUNT(*) AS count FROM ontahi_task_execution_observations
      WHERE execution_id = $1 AND snapshot ->> 'status' = 'completed'
    `,
      [JSON.stringify([taskId, runId])],
    );
    expect(observations.rows).toEqual([{ count: '1' }]);
  } finally {
    try {
      await Promise.all([...pools].map(pool => pool.end()));
    } finally {
      await container.stop();
    }
  }
}, 120_000);
