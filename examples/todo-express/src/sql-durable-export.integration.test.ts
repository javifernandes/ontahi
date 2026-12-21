import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

import { createEntityRef } from '@ontahi/core';
import { ontahi } from '@ontahi/core/runtime/server';
import { taskEventWaitSubscriptionId } from '@ontahi/core/runtime/server/tasks';
import { createMysqlEntityTasks } from '@ontahi/mysql/tasks';
import { createPostgresEntityTasks } from '@ontahi/postgres/tasks';
import { ontahiExpress } from '@ontahi/runtime-express';
import { Chunk, Deferred, Effect, Stream } from 'effect';
import express from 'express';
import { createPool } from 'mysql2/promise';
import { Pool } from 'pg';
import { GenericContainer, Wait } from 'testcontainers';
import { expect, it, vi } from 'vitest';

import {
  Tag,
  TodoItem,
  TodoItemSchedule,
  TodoList,
  TodoListCompleted,
  TodoListCreated,
  TodoListExportReady,
} from './todo.js';

vi.mock('server-only', () => ({}));

const startPostgres = async () => {
  const container = await new GenericContainer('postgres:17-alpine')
    .withEnvironment({ POSTGRES_PASSWORD: 'fixture', POSTGRES_DB: 'todo_export_test' })
    .withExposedPorts(5432)
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start();
  return {
    container,
    openPool: () =>
      new Pool({
        host: container.getHost(),
        port: container.getMappedPort(5432),
        database: 'todo_export_test',
        user: 'postgres',
        password: 'fixture',
      }),
  };
};

const startMysql = async () => {
  const password = randomUUID();
  const container = await new GenericContainer('mysql:8.4')
    .withEnvironment({ MYSQL_ROOT_PASSWORD: password, MYSQL_DATABASE: 'todo_export_test' })
    .withExposedPorts(3306)
    .withHealthCheck({
      test: [
        'CMD-SHELL',
        'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqladmin ping -h 127.0.0.1 -uroot --silent',
      ],
      interval: 1_000,
      timeout: 3_000,
      retries: 60,
    })
    .withWaitStrategy(Wait.forHealthCheck())
    .withStartupTimeout(120_000)
    .start();
  return {
    container,
    openPool: () =>
      createPool({
        host: container.getHost(),
        port: container.getMappedPort(3306),
        database: 'todo_export_test',
        user: 'root',
        password,
      }),
  };
};

it.each([
  { name: 'PostgreSQL', start: startPostgres, migrations: '../migrations/' },
  { name: 'MySQL', start: startMysql, migrations: '../migrations-mysql/' },
])(
  'resumes TodoList.export once after restarting a $name worker',
  async ({ start, migrations }) => {
    const { container, openPool } = await start();
    const pool = openPool();
    try {
      const directory = new URL(migrations, import.meta.url);
      const files = (await readdir(directory)).filter(file => file.endsWith('.sql')).sort();
      for (const file of files) {
        const sql = await readFile(new URL(file, directory), 'utf8');
        if ('getConnection' in pool) {
          const delimiter = sql.startsWith('DELIMITER $$') ? '$$' : ';';
          for (const statement of sql
            .replaceAll(/^DELIMITER .*$/gm, '')
            .split(delimiter)
            .map(part => part.trim())
            .filter(Boolean))
            await pool.query(statement);
        } else {
          await pool.query(sql);
        }
      }
      const seedDatabase: { query(sql: string): Promise<unknown> } = pool;
      await seedDatabase.query(
        `INSERT INTO todo_lists (id, name, color) VALUES ('list-inbox', 'Inbox', '#f5ddd5')`,
      );
      const mount = async (database: ReturnType<typeof openPool>) => {
        const binding =
          'getConnection' in database
            ? await createMysqlEntityTasks({ pool: database, retainedEvents: true })
            : await createPostgresEntityTasks({ pool: database, retainedEvents: true });
        const app = ontahi({
          storage: binding.storage,
          tasks: binding.tasks,
          eventRuntime: binding.eventRuntime,
          events: [TodoListCreated, TodoListCompleted, TodoListExportReady],
          capabilities: { runtime: { model: { provider: undefined } } },
          entities: [TodoList, TodoItem, TodoItemSchedule, Tag, binding.entity],
        });
        return { app, binding };
      };
      const { app, binding } = await mount(pool);
      const storage = binding.tasks.storage;
      const withWorker = async <A>(
        use: (worker: Awaited<ReturnType<typeof mount>>['binding']) => Promise<A>,
      ) => {
        const workerPool = openPool();
        try {
          const { binding: worker } = await mount(workerPool);
          return await use(worker);
        } finally {
          await workerPool.end();
        }
      };
      const runOnce = () => withWorker(worker => Effect.runPromise(worker.runNextCheckpoint()));

      vi.spyOn(app.graph, 'listHttpIngress').mockReturnValue([
        {
          operationId: 'TodoList.export',
          entityName: 'TodoList',
          operationName: 'export',
          kind: 'http',
          method: 'POST',
          route: '/request-export',
          provider: 'fixture',
        },
      ]);
      const server = express();
      server.use(
        ontahiExpress(app, {
          legacyRuntimeEndpoints: false,
          ingress: {
            providers: {
              fixture: {
                receive: async request => {
                  if (request.headers.get('authorization') !== 'Bearer fixture') {
                    return { kind: 'rejected', status: 401, error: 'Invalid fixture credentials' };
                  }
                  const payload = (await request.json()) as { requestId: string };
                  return {
                    kind: 'accepted',
                    provider: 'fixture',
                    event: 'export',
                    deliveryId: request.headers.get('x-delivery-id'),
                    correlation: { requestId: payload.requestId },
                    payload,
                  };
                },
              },
            },
            eventRoutes: [
              {
                eventId: TodoListExportReady.id,
                eventVersion: TodoListExportReady.version,
                method: 'POST',
                route: '/export-ready',
                provider: 'fixture',
              },
            ],
          },
        }),
      );
      const listener = await new Promise<ReturnType<typeof server.listen>>(resolve => {
        const listening = server.listen(0, '127.0.0.1', () => resolve(listening));
      });
      try {
        const address = listener.address();
        if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
        const send = (path: string, body: unknown, deliveryId: string, authenticated = true) =>
          fetch(`http://127.0.0.1:${address.port}${path}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-delivery-id': deliveryId,
              ...(authenticated ? { authorization: 'Bearer fixture' } : {}),
            },
            body: JSON.stringify(body),
          });

        const requestId = 'export-request-1';
        const input = { list: createEntityRef('TodoList', { id: 'list-inbox' }), requestId };
        expect((await send('/request-export', input, 'start-1', false)).status).toBe(401);
        expect(await Effect.runPromise(storage.listRecent())).toEqual([]);
        expect((await send('/request-export', input, 'start-1')).status).toBe(200);
        const [queued] = await Effect.runPromise(storage.listRecent());
        const ref = { taskId: queued!.taskId, runId: queued!.runId };
        expect(queued?.status).toBe('queued');
        const completeAll = app.resolveOperation('TodoList.completeAll');
        expect(completeAll).toBeDefined();
        const inline = await app.invokeOperation(completeAll!, { list: input.list });
        expect(inline.ok).toBe(true);
        await expect
          .poll(
            async () => {
              const runs = await Effect.runPromise(storage.listRecent());
              const run = runs.find(run => run.taskId === 'TodoList.completeAll');
              return { status: run?.status, error: run?.error };
            },
            { timeout: 5_000 },
          )
          .toEqual({ status: 'completed', error: undefined });
        const subscribed = await Effect.runPromise(Deferred.make<void>());
        const observeController = new AbortController();
        const observation = Effect.runPromise(
          app.app.task.observe(ref).pipe(
            Stream.tap(() => Deferred.succeed(subscribed, undefined)),
            Stream.takeUntil(snapshot => snapshot.status === 'completed'),
            Stream.runCollect,
            Effect.timeout('5 seconds'),
          ),
          { signal: observeController.signal },
        );
        try {
          await Effect.runPromise(Deferred.await(subscribed).pipe(Effect.timeout('5 seconds')));
          expect(await runOnce()).toEqual(ref);
          await expect(app.getTaskSnapshot(ref)).resolves.toMatchObject({
            status: 'waiting',
            waitingOn: { eventId: TodoListExportReady.id },
          });

          await expect(Effect.runPromise(storage.loadSource(ref))).resolves.toMatchObject({
            ...ref,
            status: 'waiting',
            checkpoint: { state: { step: 'wait-for-export', requestId } },
          });

          const output = { requestId, url: 'https://example.test/todo-export.zip' };
          const occurrences: string[] = [];
          for (let attempt = 0; attempt < 2; attempt += 1) {
            const response = await send('/export-ready', output, 'ready-1');
            expect(response.ok).toBe(true);
            const { occurrenceId } = (await response.json()) as { occurrenceId: string };
            expect(occurrenceId).toBeTruthy();
            occurrences.push(occurrenceId);
          }
          expect(new Set(occurrences).size).toBe(2);
          const results = await Promise.all([runOnce(), runOnce()]);
          expect(results.filter(Boolean)).toEqual([ref]);
          await expect(runOnce()).resolves.toBeUndefined();
          await expect(app.getTaskSnapshot(ref)).resolves.toMatchObject({
            ...ref,
            status: 'completed',
            result: { url: output.url },
          });
          const inspection = binding.eventRuntime?.deliveryInspection;
          if (!inspection) throw new Error('Expected retained Event delivery inspection');
          const subscription = taskEventWaitSubscriptionId(ref, `todo-list-export:${requestId}`);
          const deliveries = await inspection.inspect(subscription, { limit: 10 });
          expect(deliveries.filter(delivery => delivery.state === 'acknowledged')).toEqual([
            expect.objectContaining({ occurrenceId: occurrences[0], attempt: 1 }),
          ]);
          expect(Chunk.toReadonlyArray(await observation).map(snapshot => snapshot.status)).toEqual(
            ['queued', 'running', 'waiting', 'running', 'completed'],
          );
        } finally {
          observeController.abort();
          await observation.catch(() => {});
        }
      } finally {
        await new Promise<void>((resolve, reject) =>
          listener.close(error => (error ? reject(error) : resolve())),
        );
      }
    } finally {
      await pool.end();
      await container.stop();
    }
  },
  180_000,
);
