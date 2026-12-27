import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { createEntityRef } from '@ontahi/core';
import {
  createRuntimeProtocolExchange,
  toOperationProtocolRequest,
} from '@ontahi/core/runtime/protocol';
import { ontahi } from '@ontahi/core/runtime/server';
import { taskEventWaitSubscriptionId } from '@ontahi/core/runtime/server/tasks';
import { createMysqlEntityTasks } from '@ontahi/mysql/tasks';
import { createPostgresEntityTasks } from '@ontahi/postgres/tasks';
import { createFetchRuntimeTransport } from '@ontahi/react/graph';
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
  const connectionString = `postgresql://postgres:fixture@${container.getHost()}:${container.getMappedPort(5432)}/todo_export_test`;
  return { container, connectionString, openPool: () => new Pool({ connectionString }) };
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
  const connectionString = `mysql://root:${password}@${container.getHost()}:${container.getMappedPort(3306)}/todo_export_test`;
  return { container, connectionString, openPool: () => createPool(connectionString) };
};

const databases = [
  { name: 'PostgreSQL', engine: 'postgres', start: startPostgres, migrations: '../migrations/' },
  { name: 'MySQL', engine: 'mysql', start: startMysql, migrations: '../migrations-mysql/' },
];

const initializeDatabase = async (
  pool: Pool | ReturnType<typeof createPool>,
  migrations: string,
) => {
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
};

it.each(databases)(
  'resumes TodoList.export once after restarting a $name worker',
  async ({ start, migrations }) => {
    const { container, openPool } = await start();
    const pool = openPool();
    try {
      await initializeDatabase(pool, migrations);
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

const launchTodoHost = (engine: string, connectionString: string) => {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', fileURLToPath(new URL('./server.ts', import.meta.url))],
    {
      env: {
        ...process.env,
        DATABASE_URL: connectionString,
        TODO_STORAGE: engine,
        TODO_TASK_STORAGE: undefined,
        TODO_TASK_RUNTIME: 'langgraph',
        TODO_AUTH_MODE: 'disabled',
        TODO_LLM_MODEL: undefined,
        TODO_TOPOLOGY_DEMO: undefined,
        NODE_ENV: 'test',
        PORT: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', data => {
    output += data;
  });
  child.stderr.on('data', data => {
    output += data;
  });
  const exited = once(child, 'exit');
  const origin = async () => {
    let port: string | undefined;
    await vi.waitFor(
      () => {
        if (child.exitCode !== null) throw new Error(output);
        port = /listening on http:\/\/localhost:(\d+)/.exec(output)?.[1];
        expect(port, output).toBeDefined();
      },
      { timeout: 15_000 },
    );
    return `http://127.0.0.1:${port}`;
  };
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  };
  return { origin, close };
};

it.each(databases)(
  'resumes TodoList.export once after restarting the $name LangGraph host',
  async ({ engine, start, migrations }) => {
    const { container, openPool, connectionString } = await start();
    const pool = openPool();
    const hosts: ReturnType<typeof launchTodoHost>[] = [];
    try {
      await initializeDatabase(pool, migrations);
      const first = launchTodoHost(engine, connectionString);
      hosts.push(first);
      const firstOrigin = await first.origin();
      const exchange = createRuntimeProtocolExchange({
        transport: createFetchRuntimeTransport({ endpoint: `${firstOrigin}/runtime` }),
      });
      const requestId = 'langgraph-export-restart';
      const invocation = (await exchange({
        family: 'operation',
        body: toOperationProtocolRequest({
          kind: 'invoke',
          operationId: 'TodoList.export',
          input: { list: createEntityRef('TodoList', { id: 'list-inbox' }), requestId },
        }),
      })) as { result: { ok: boolean; value: { taskId: string; runId: string } } };
      expect(invocation.result).toMatchObject({
        ok: true,
        value: { taskId: 'TodoList.export', runId: expect.any(String) },
      });
      const { taskId, runId } = invocation.result.value;
      const ref = { taskId, runId };

      const binding =
        'getConnection' in pool
          ? await createMysqlEntityTasks({ pool, retainedEvents: true })
          : await createPostgresEntityTasks({ pool, retainedEvents: true });
      ontahi({ storage: binding.storage, entities: [binding.entity], tasks: binding.tasks });
      const read = () => Effect.runPromise(binding.tasks.storage.loadSource(ref));
      await vi.waitFor(
        async () => {
          const source = await read();
          expect(source).toMatchObject({
            ...ref,
            status: 'waiting',
            checkpoint: {
              eventWait: { eventId: TodoListExportReady.id, correlation: { requestId } },
            },
            runtime: { name: 'langgraph' },
          });
          expect(source.runtime?.executionLease).toBeUndefined();
        },
        { timeout: 10_000 },
      );
      await first.close();

      const restarted = launchTodoHost(engine, connectionString);
      hosts.push(restarted);
      const restartedOrigin = await restarted.origin();
      const url = 'https://example.test/restarted-export.json';
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await fetch(`${restartedOrigin}/fixtures/todo-list-export-ready`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-todo-export-fixture': 'ready',
            'x-todo-delivery': 'restarted-export',
          },
          body: JSON.stringify({ requestId, url }),
        });
        expect(response.ok).toBe(true);
      }
      // Read the Entity directly so an HTTP snapshot request cannot drive recovery.
      await vi.waitFor(
        async () => {
          await expect(read()).resolves.toMatchObject({
            ...ref,
            status: 'completed',
            result: { url },
          });
        },
        { timeout: 10_000 },
      );
      const inspection = binding.eventRuntime?.deliveryInspection;
      if (!inspection) throw new Error('Expected retained Event delivery inspection');
      const subscription = taskEventWaitSubscriptionId(ref, `todo-list-export:${requestId}`);
      const deliveries = await inspection.inspect(subscription, { limit: 10 });
      expect(deliveries.filter(delivery => delivery.state === 'acknowledged')).toEqual([
        expect.objectContaining({ attempt: 1 }),
      ]);
      const runs = await Effect.runPromise(binding.tasks.storage.listRecent());
      expect(runs.filter(run => run.taskId === taskId)).toEqual([
        expect.objectContaining({ ...ref, status: 'completed' }),
      ]);
    } finally {
      try {
        await Promise.all(hosts.map(host => host.close()));
      } finally {
        await pool.end();
        await container.stop();
      }
    }
  },
  180_000,
);
