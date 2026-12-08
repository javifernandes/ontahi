import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { graphSchema } from '@ontahi/core';
import {
  createEventApplication,
  defineEvent,
  defineTask,
  defineTaskExecution,
  defineTaskExecutionStep,
} from '@ontahi/core/runtime/server';
import {
  createInProcessTaskRuntime,
  createTaskEventResume,
  defineIdempotentTaskEffect,
  durableOperationConformanceCases,
  verifyDurableOperationConformance,
  taskEventWaitSubscriptionId,
  taskReconciliationCases,
  verifyTaskReconciliationConformance,
  verifyTaskStorageConformance,
} from '@ontahi/core/runtime/server/tasks';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Chunk, Deferred, Effect, Stream } from 'effect';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPostgresEventRuntime, createTaskWorkerEventRuntime } from '../events/runtime.js';
import { createPostgresEventSchemaSql } from '../events/schema.js';

import { createPostgresTaskEventDeadlinePoller } from './event-deadline.js';
import { createLeasedPostgresTaskStorage, createPostgresTaskStorage } from './runtime.js';
import {
  createPostgresTaskSchemaSql,
  resolveTaskObservationTableName,
  verifyPostgresTaskRunSchema,
} from './schema.js';
import { createPostgresTaskWorker } from './worker.js';

const taskTables = { runs: 'ontahi_task_storage_test_runs' } as const;
const eventTables = {
  occurrences: 'ontahi_task_storage_test_event_occurrences',
  subscriptions: 'ontahi_task_storage_test_event_subscriptions',
  deliveries: 'ontahi_task_storage_test_event_deliveries',
} as const;

describe('PostgreSQL Task Storage', () => {
  let container: StartedPostgreSqlContainer | undefined;
  let pool: Pool;
  let connectionString: string;

  beforeAll(async () => {
    const externalConnectionUri = process.env.ONTAHI_POSTGRES_TEST_URL;
    if (externalConnectionUri) connectionString = externalConnectionUri;
    else {
      container = await new PostgreSqlContainer('postgres:17-alpine').start();
      connectionString = container.getConnectionUri();
    }
    pool = new Pool({ connectionString });
    for (const statement of [
      ...createPostgresTaskSchemaSql(taskTables),
      ...createPostgresEventSchemaSql(eventTables),
    ])
      await pool.query(statement);
  });

  beforeEach(() =>
    pool.query(
      `TRUNCATE ${taskTables.runs}, ${eventTables.deliveries}, ${eventTables.subscriptions}, ${eventTables.occurrences} CASCADE`,
    ),
  );

  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  });

  const storage = () =>
    createPostgresTaskStorage({
      pool,
      tables: taskTables,
      now: () => new Date('2026-10-14T00:00:00.000Z'),
    });

  it('verifies the migrated Task Runs table and detects a missing checkpoint', async () => {
    await expect(
      verifyPostgresTaskRunSchema({ pool, tables: taskTables }),
    ).resolves.toBeUndefined();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`CREATE TEMP TABLE incomplete_task_runs (LIKE "${taskTables.runs}")`);
      await client.query('ALTER TABLE incomplete_task_runs DROP COLUMN checkpoint');
      await expect(
        verifyPostgresTaskRunSchema({ pool: client, tables: { runs: 'incomplete_task_runs' } }),
      ).rejects.toThrow('missing columns: checkpoint');
    } finally {
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }
  });

  it('passes the provider-neutral Task Storage conformance proof', async () => {
    await verifyTaskStorageConformance({
      createStorage: storage,
      identityPrefix: 'postgres-conformance',
    });
  });

  it('persists enqueue trace context and fences execution ordinals by lease', async () => {
    const ref = { taskId: 'fixture.trace', runId: 'run' };
    const enqueueTrace = { traceId: '1'.repeat(32), spanId: '2'.repeat(16), traceFlags: 1 };
    await Effect.runPromise(storage().create({ ...ref, enqueueTrace }));
    await expect(Effect.runPromise(storage().loadSource(ref))).resolves.toMatchObject({
      enqueueTrace,
    });

    const claim = (token: string) =>
      pool.query(
        `UPDATE ${taskTables.runs} SET worker_token = $1,
          worker_lease_until = clock_timestamp() + interval '1 minute'
         WHERE task_id = $2 AND run_id = $3`,
        [token, ref.taskId, ref.runId],
      );
    const worker = (token: string) =>
      createLeasedPostgresTaskStorage({ pool, tables: taskTables }, token);
    await claim('initial');
    await expect(Effect.runPromise(worker('initial').beginExecution!(ref))).resolves.toBe(1);
    await claim('replacement');
    await expect(
      Effect.runPromise(Effect.flip(worker('initial').beginExecution!(ref))),
    ).resolves.toMatchObject({ reason: 'task_worker_lease_lost' });
    await expect(Effect.runPromise(worker('replacement').beginExecution!(ref))).resolves.toBe(2);
  });

  it('fences concurrent transitions within the same transaction', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const store = createPostgresTaskStorage({ pool: client, tables: taskTables });
      const ref = { taskId: 'Customer.transaction-fence', runId: 'run' };
      const runtime = { name: 'vercel-workflow' };
      await Effect.runPromise(store.create({ ...ref, runtime }));
      await Effect.runPromise(
        store.updateIfStatus!(
          ref,
          'queued',
          { runtime: { ...runtime, runId: 'provider' } },
          { runtime },
        ),
      );
      expect((await Effect.runPromise(store.loadSource(ref))).runtime?.runId).toBe('provider');
      expect(
        await Effect.runPromise(
          store.updateIfStatus!(ref, 'queued', { status: 'cancelled' }, { runtime }),
        ),
      ).toBeUndefined();
      const transitions = await Promise.all([
        Effect.runPromise(store.updateIfStatus!(ref, 'queued', { status: 'cancelled' })),
        Effect.runPromise(store.updateIfStatus!(ref, 'queued', { status: 'completed' })),
      ]);
      const committed = transitions.filter(snapshot => snapshot !== undefined);
      expect(committed).toHaveLength(1);
      expect((await Effect.runPromise(store.getSnapshot(ref))).status).toBe(committed[0]?.status);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('rejects an expired runtime lease and writes from its former owner after takeover', async () => {
    const store = storage();
    const ref = { taskId: 'Customer.runtime-lease', runId: 'run' };
    const expired = {
      name: 'langgraph',
      runId: 'original-thread',
      executionLease: { token: 'first', expiresAt: '2000-01-01T00:00:00Z' },
    };
    await Effect.runPromise(store.create({ ...ref, runtime: expired }));
    await Effect.runPromise(store.update(ref, { status: 'running' }));
    const finish = { status: 'completed', result: 'stale' } as const;
    await expect(
      Effect.runPromise(
        store.updateIfStatus!(ref, 'running', finish, {
          runtime: expired,
          leaseState: 'live',
        }),
      ),
    ).resolves.toBeUndefined();

    const current = {
      ...expired,
      runId: 'recovered-thread',
      executionLease: { token: 'second', expiresAt: '2099-01-01T00:00:00Z' },
    };
    await expect(
      Effect.runPromise(
        store.updateIfStatus!(
          ref,
          'running',
          { runtime: current },
          { runtime: expired, leaseState: 'available' },
        ),
      ),
    ).resolves.toMatchObject({ status: 'running' });
    await expect(
      Effect.runPromise(
        store.updateIfStatus!(
          ref,
          'running',
          { runtime: expired },
          {
            runtime: current,
            leaseState: 'available',
          },
        ),
      ),
    ).resolves.toBeUndefined();
    await expect(
      Effect.runPromise(
        store.updateIfStatus!(ref, 'running', finish, {
          runtime: expired,
          leaseState: 'live',
        }),
      ),
    ).resolves.toBeUndefined();
    await expect(
      Effect.runPromise(
        store.updateIfStatus!(
          ref,
          'running',
          { ...finish, result: 'recovered' },
          {
            runtime: current,
            leaseState: 'live',
          },
        ),
      ),
    ).resolves.toMatchObject({ status: 'completed', result: 'recovered' });
  });

  it.each(taskReconciliationCases)('reconciles a remote Customer when $scenario', row =>
    verifyTaskReconciliationConformance(row, {
      createStorage: storage,
      createRuntime: store => createInProcessTaskRuntime({ storage: store }),
    }),
  );

  it.each(taskReconciliationCases)(
    'queue worker reconciles a remote Customer when $scenario',
    row =>
      verifyTaskReconciliationConformance(row, {
        createStorage: storage,
        createRuntime: store =>
          createInProcessTaskRuntime({ storage: store, deferExplicitExecution: true }),
        runWorker: (task, signal) =>
          createPostgresTaskWorker({
            pool,
            tables: taskTables,
            tasks: [task],
          }).runOnce(signal),
      }),
  );

  it('polls for new work after an empty scan and stops on shutdown', async () => {
    const execute = vi.fn(() => Effect.succeed({ kind: 'complete' as const, result: 'saved' }));
    const task = defineTask<undefined, string>({
      id: 'Customer.poll',
      execution: defineTaskExecution<undefined, { step: string }, string>({
        initial: () => ({ step: 'work' }),
        steps: { work: { run: execute } },
      }),
      run: () => Effect.dieMessage('Explicit execution required'),
    });
    const runtime = createInProcessTaskRuntime({
      storage: storage(),
      deferExplicitExecution: true,
    });
    const worker = createPostgresTaskWorker({ pool, tables: taskTables, tasks: [task] });
    const runOnce = vi.spyOn(worker, 'runOnce');
    const controller = new AbortController();
    const running = worker.run({ signal: controller.signal, pollIntervalMs: 25 });
    try {
      await expect(runOnce.mock.results[0]?.value).resolves.toBeUndefined();
      const first = await Effect.runPromise(runtime.start(task, undefined));
      const second = await Effect.runPromise(runtime.start(task, undefined));
      await vi.waitFor(async () => {
        for (const ref of [first, second]) {
          await expect(Effect.runPromise(runtime.getSnapshot(ref))).resolves.toMatchObject({
            status: 'completed',
            result: 'saved',
          });
        }
      });
      expect(execute).toHaveBeenCalledTimes(2);
    } finally {
      controller.abort();
      await running;
    }
    const pollsAtShutdown = runOnce.mock.calls.length;
    await expect(worker.run({ signal: controller.signal })).resolves.toBeUndefined();
    expect(runOnce).toHaveBeenCalledTimes(pollsAtShutdown);
  });

  it('rejects a stale timer claim after a new timer is parked at the same deadline', async () => {
    const store = storage();
    const ref = { taskId: 'Customer.staleTimer', runId: 'run' };
    const oldState = { version: 1 as const, state: { step: 'old' } };
    const newState = { version: 1 as const, state: { step: 'new' } };
    const dueAtMs = Date.now();
    await Effect.runPromise(store.create(ref));
    await Effect.runPromise(
      store.update(ref, {
        status: 'waiting',
        checkpoint: { ...oldState, timer: { id: 'first', dueAtMs } },
      }),
    );
    await expect(
      Effect.runPromise(store.claimTimer!(ref, 'first', oldState)),
    ).resolves.toMatchObject({ status: 'running' });
    const pending = { ...newState, timer: { id: 'second', dueAtMs } };
    await Effect.runPromise(store.update(ref, { status: 'waiting', checkpoint: pending }));
    await expect(
      Effect.runPromise(store.claimTimer!(ref, 'first', oldState)),
    ).resolves.toBeUndefined();
    await expect(Effect.runPromise(store.loadSource(ref))).resolves.toMatchObject({
      checkpoint: pending,
    });
    await expect(
      Effect.runPromise(store.claimTimer!(ref, 'second', newState)),
    ).resolves.toMatchObject({ status: 'running' });
  });

  it('discovers terminal unlinked submissions after their lease expires', async () => {
    const store = storage();
    const ref = { taskId: 'Customer.submit', runId: 'terminal' };
    const runtime = {
      name: 'vercel-workflow',
      submissionProtocol: 'journal-v1' as const,
      submissionPending: true,
      submissionJournal: { runId: 'wrun-original', payload: 'opaque' },
      executionLease: { token: 'owner', expiresAt: '2999-01-01T00:00:00.000Z' },
    };
    await Effect.runPromise(store.create({ ...ref, runtime }));
    await Effect.runPromise(store.update(ref, { status: 'completed', result: 'original' }));
    const discover = (taskIds: string[]) =>
      Effect.runPromise(store.listRunnableSubmissions('vercel-workflow', taskIds, 1));
    await expect(discover([ref.taskId])).resolves.toEqual([]);
    await Effect.runPromise(
      store.update(ref, {
        runtime: {
          ...runtime,
          executionLease: { token: 'owner', expiresAt: '2000-01-01T00:00:00.000Z' },
        },
      }),
    );
    await expect(discover(['other'])).resolves.toEqual([]);
    await expect(discover([ref.taskId])).resolves.toEqual([ref]);
    await Effect.runPromise(
      store.attachRuntimeRef(ref, { name: 'vercel-workflow', runId: 'wrun-original' }),
    );
    await expect(discover([ref.taskId])).resolves.toEqual([]);
  });

  it('discovers only due timer identities and recoverable continuations for registered Tasks', async () => {
    const store = storage();
    const taskId = 'Customer.timer-discovery';
    const due = { taskId, runId: 'due' };
    const future = { taskId, runId: 'future' };
    const recovering = { taskId, runId: 'recovering' };
    const foreign = { taskId, runId: 'foreign' };
    const checkpoint = { version: 1 as const, state: { step: 'resume' } };
    for (const ref of [due, future, recovering, foreign]) {
      await Effect.runPromise(
        store.create({
          ...ref,
          runtime: { name: ref === foreign ? 'vercel-workflow' : 'langgraph' },
        }),
      );
      await Effect.runPromise(
        store.update(ref, {
          status: 'waiting',
          checkpoint: {
            ...checkpoint,
            timer: { id: ref.runId, dueAtMs: ref === future ? 8_000_000_000_000 : 0 },
          },
        }),
      );
    }
    await Effect.runPromise(
      store.claimTimer!(recovering, 'recovering', {
        ...checkpoint,
        timerResume: true,
      }),
    );
    await expect(
      Effect.runPromise(store.listRunnableTimers!('langgraph', ['other'])),
    ).resolves.toEqual([]);
    const candidates = await Effect.runPromise(store.listRunnableTimers!('langgraph', [taskId]));
    expect(candidates).toHaveLength(2);
    expect(candidates).toEqual(expect.arrayContaining([{ ...due, timerId: 'due' }, recovering]));
  });

  it('resumes a durable timer with a second worker after the first shuts down', async () => {
    const {
      rows: [clock],
    } = await pool.query<{ due_at: Date }>(
      "SELECT clock_timestamp() + interval '2 seconds' AS due_at",
    );
    const dueAt = clock!.due_at.toISOString();
    const prepare = vi.fn(() =>
      Effect.succeed({
        kind: 'timer' as const,
        dueAt,
        state: { step: 'resume', marker: 'saved' },
      }),
    );
    const resume = vi.fn(({ state }: { state: { marker?: string } }) =>
      Effect.succeed({ kind: 'complete' as const, result: state.marker }),
    );
    const task = defineTask<undefined, string | undefined>({
      id: 'Customer.timer',
      execution: defineTaskExecution<
        undefined,
        { step: string; marker?: string },
        string | undefined
      >({
        initial: () => ({ step: 'prepare' }),
        steps: { prepare: { run: prepare }, resume: { run: resume } },
      }),
      run: () => Effect.dieMessage('Explicit execution required'),
    });
    const store = storage();
    const runtime = createInProcessTaskRuntime({ storage: store, deferExplicitExecution: true });
    const run = await Effect.runPromise(runtime.start(task, undefined));
    const ref = { taskId: run.taskId, runId: run.runId };
    const createWorker = () =>
      createPostgresTaskWorker({ pool, tables: taskTables, tasks: [task] });
    const first = createWorker();
    const second = createWorker();
    const shutdown = new AbortController();
    const polling = first.run({ signal: shutdown.signal, pollIntervalMs: 10_000 });
    try {
      await vi.waitFor(async () => {
        await expect(Effect.runPromise(runtime.getSnapshot(ref))).resolves.toMatchObject({
          status: 'waiting',
          waitingOn: { kind: 'timer', dueAt },
        });
      });
    } finally {
      shutdown.abort();
      await polling;
    }
    await expect(second.runOnce()).resolves.toBeUndefined();
    const {
      rows: [before],
    } = await pool.query<{ before_deadline: boolean }>(
      'SELECT clock_timestamp() < $1::timestamptz AS before_deadline',
      [dueAt],
    );
    const journal = resolveTaskObservationTableName(taskTables);
    const {
      rows: [waitingEntry],
    } = await pool.query<{ due_ms: string }>(
      `SELECT snapshot -> 'checkpoint' -> 'timer' ->> 'dueAtMs' AS due_ms
       FROM "${journal}" WHERE task_id = $1 AND run_id = $2 AND snapshot ->> 'status' = 'waiting'`,
      [ref.taskId, ref.runId],
    );
    expect(waitingEntry?.due_ms).toBe(String(Date.parse(dueAt)));
    expect(before?.before_deadline).toBe(true);
    expect(resume).not.toHaveBeenCalled();

    await vi.waitFor(
      async () => {
        const {
          rows: [clock],
        } = await pool.query<{ due: boolean }>(
          'SELECT clock_timestamp() >= $1::timestamptz AS due',
          [dueAt],
        );
        expect(clock?.due).toBe(true);
      },
      { timeout: 5000 },
    );
    await expect(second.runOnce()).resolves.toEqual(ref);
    await expect(second.runOnce()).resolves.toBeUndefined();
    await expect(Effect.runPromise(runtime.getSnapshot(ref))).resolves.toMatchObject({
      status: 'completed',
      result: 'saved',
    });
    expect(prepare).toHaveBeenCalledOnce();
    expect(resume).toHaveBeenCalledOnce();
  });

  it.each(['recovers', 'exhausts'] as const)(
    'keeps the retry key and attempt budget when a restarted worker %s',
    async outcome => {
      const unavailable = { reason: 'provider_unavailable', message: 'Rejected before writing' };
      const execute = vi.fn(
        (_input: string, _providerKey: string): Effect.Effect<string, typeof unavailable> =>
          outcome === 'recovers' && execute.mock.calls.length === 2
            ? Effect.succeed('customer-1')
            : Effect.fail(unavailable),
      );
      const effect = defineIdempotentTaskEffect({
        id: 'create-customer',
        retryWindowMs: 60_000,
        isDefinitiveFailure: failure => failure.reason === unavailable.reason,
        execute,
      });
      type State = { step: string; retry?: ReturnType<typeof effect.prepareRetry> };
      const prepare = vi.fn((ref: { taskId: string; runId: string }) =>
        effect.prepareRetry(ref, 'customer-1', 'Ada', {
          maxAttempts: 2,
          when: [unavailable.reason],
          backoff: { kind: 'fixed', delayMs: 2500 },
        }),
      );
      const task = defineTask<undefined, string>({
        id: 'Customer.retry',
        execution: defineTaskExecution<undefined, State, string>({
          initial: () => ({ step: 'prepare' }),
          steps: {
            prepare: {
              run: ({ context }) =>
                Effect.succeed({
                  kind: 'continue',
                  state: { step: 'create', retry: prepare(context) },
                }),
            },
            create: {
              run: ({ state }) =>
                effect.runAttempt(state.retry!).pipe(
                  Effect.map(attempt =>
                    attempt.kind === 'success'
                      ? { kind: 'complete', result: attempt.result }
                      : {
                          kind: 'timer',
                          dueAt: attempt.dueAt,
                          state: { ...state, retry: attempt.retry },
                        },
                  ),
                ),
            },
          },
        }),
        run: () => Effect.dieMessage('Explicit execution required'),
      });
      const store = storage();
      const runtime = createInProcessTaskRuntime({ storage: store, deferExplicitExecution: true });
      const run = await Effect.runPromise(runtime.start(task, undefined));
      const ref = { taskId: run.taskId, runId: run.runId };
      const createWorker = () =>
        createPostgresTaskWorker({ pool, tables: taskTables, tasks: [task] });
      const first = createWorker();
      const shutdown = new AbortController();
      const polling = first.run({ signal: shutdown.signal, pollIntervalMs: 10_000 });
      let dueAtMs = 0;
      try {
        await vi.waitFor(async () => {
          const waiting = await Effect.runPromise(store.loadSource(ref));
          expect(waiting.status).toBe('waiting');
          expect(waiting.checkpoint?.state).toMatchObject({
            step: 'create',
            retry: {
              attempt: 2,
              policy: { maxAttempts: 2 },
              prepared: { providerKey: execute.mock.calls[0]?.[1] },
            },
          });
          dueAtMs = waiting.checkpoint!.timer!.dueAtMs;
        });
        expect(execute).toHaveBeenCalledTimes(1);
      } finally {
        shutdown.abort();
        await polling;
      }

      const second = createWorker();
      await expect(second.runOnce()).resolves.toBeUndefined();
      expect(execute).toHaveBeenCalledTimes(1);
      await vi.waitFor(
        async () => {
          const {
            rows: [clock],
          } = await pool.query<{ due: boolean }>(
            'SELECT extract(epoch FROM clock_timestamp()) * 1000 >= $1::bigint AS due',
            [dueAtMs],
          );
          expect(clock?.due).toBe(true);
        },
        { timeout: 6000 },
      );
      await expect(second.runOnce()).resolves.toEqual(ref);
      await expect(second.runOnce()).resolves.toBeUndefined();
      await expect(Effect.runPromise(runtime.getSnapshot(ref))).resolves.toMatchObject(
        outcome === 'recovers'
          ? { status: 'completed', result: 'customer-1' }
          : { status: 'failed', error: { code: 'task_effect_retry_exhausted' } },
      );
      expect(prepare).toHaveBeenCalledOnce();
      const key = execute.mock.calls[0]?.[1];
      expect(key).toMatch(/^[a-f0-9]{64}$/);
      expect(execute.mock.calls).toEqual([
        ['Ada', key],
        ['Ada', key],
      ]);
    },
  );

  it.each(['completes', 'crashes'] as const)(
    'renews a long step and preserves the run when the original worker %s',
    async outcome => {
      const leaseMs = 2400;
      const prepare = vi.fn(() => Effect.dieMessage('The prepare checkpoint already ran'));
      const resume = vi.fn(({ state }: { state: { step: string; marker?: string } }) =>
        Effect.succeed({ kind: 'complete' as const, result: `recovered:${state.marker}` }),
      );
      const task = defineTask<undefined, string>({
        id: 'Customer.long-step',
        execution: defineTaskExecution<undefined, { step: string; marker?: string }, string>({
          initial: () => ({ step: 'prepare' }),
          steps: { prepare: { run: prepare }, work: { run: resume } },
        }),
        run: () => Effect.dieMessage('Explicit execution required'),
      });
      const store = storage();
      const runtime = createInProcessTaskRuntime({ storage: store, deferExplicitExecution: true });
      const ref = await Effect.runPromise(runtime.start(task, undefined));
      const second = createPostgresTaskWorker({ pool, tables: taskTables, tasks: [task], leaseMs });
      const child = fork(
        fileURLToPath(new URL('../../test/fixtures/task-lease-worker.mjs', import.meta.url)),
        [task.id, taskTables.runs, String(leaseMs)],
        {
          execArgv: [],
          env: { ...process.env, ONTAHI_POSTGRES_TEST_URL: connectionString },
          stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        },
      );
      let diagnostics = '';
      child.stderr?.setEncoding('utf8').on('data', data => {
        diagnostics += data;
      });
      const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
        resolve => {
          child.once('exit', (code, signal) => resolve({ code, signal }));
          child.once('error', () => resolve({ code: null, signal: null }));
        },
      );
      try {
        await expect(
          Promise.race([
            new Promise(resolve => child.once('message', resolve)),
            exited.then(() => {
              throw new Error(`Worker exited before its checkpoint: ${diagnostics}`);
            }),
          ]),
        ).resolves.toEqual({ marker: 'saved' });
        const readLease = async () =>
          (
            await pool.query<{
              worker_token: string;
              worker_lease_until: Date;
              current_time: Date;
            }>(
              `SELECT worker_token, worker_lease_until, clock_timestamp() AS current_time
           FROM "${taskTables.runs}" WHERE task_id = $1 AND run_id = $2`,
              [ref.taskId, ref.runId],
            )
          ).rows[0]!;
        const original = await readLease();
        await vi.waitFor(
          async () => {
            const current = await readLease();
            expect(current.current_time.getTime()).toBeGreaterThan(
              original.worker_lease_until.getTime(),
            );
            expect(current.worker_token).toBe(original.worker_token);
            expect(current.worker_lease_until.getTime()).toBeGreaterThan(
              current.current_time.getTime(),
            );
          },
          { timeout: 10_000, interval: 50 },
        );
        await expect(second.runOnce()).resolves.toBeUndefined();
        expect(resume).not.toHaveBeenCalled();

        if (outcome === 'crashes') {
          expect(child.kill('SIGKILL')).toBe(true);
          await expect(exited).resolves.toMatchObject({ signal: 'SIGKILL' });
          await vi.waitFor(
            async () => {
              expect(await second.runOnce()).toEqual({ taskId: ref.taskId, runId: ref.runId });
            },
            { timeout: 10_000, interval: 50 },
          );
          expect(resume).toHaveBeenCalledOnce();
        } else {
          child.send('finish');
          await expect(exited, diagnostics).resolves.toMatchObject({ code: 0 });
          expect(resume).not.toHaveBeenCalled();
        }
        expect(prepare).not.toHaveBeenCalled();
        await expect(Effect.runPromise(store.getSnapshot(ref))).resolves.toMatchObject({
          runId: ref.runId,
          status: 'completed',
          result: outcome === 'crashes' ? 'recovered:saved' : 'original',
        });
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await exited;
      }
    },
  );

  it('releases an approval wait and lets a worker resume the claimed response', async () => {
    const task = defineTask<undefined, string>({
      id: 'Customer.approval',
      execution: defineTaskExecution<undefined, { step: string }, string>({
        initial: () => ({ step: 'approve' }),
        steps: {
          approve: {
            run: ({ response, state }) =>
              Effect.succeed(
                response && 'decision' in response
                  ? { kind: 'complete', result: response.decision }
                  : {
                      kind: 'interaction',
                      state,
                      interaction: {
                        id: 'customer-approval',
                        prompt: 'Approve?',
                        proposal: { id: 'proposal', summary: 'Approve customer', requests: [{}] },
                      },
                    },
              ),
          },
        },
      }),
      run: () => Effect.dieMessage('Explicit execution required'),
    });
    const runtime = createInProcessTaskRuntime({
      storage: storage(),
      deferExplicitExecution: true,
    });
    const worker = createPostgresTaskWorker({ pool, tables: taskTables, tasks: [task] });
    await Effect.runPromise(
      storage().create({
        taskId: task.id,
        runId: 'inline-run',
        checkpoint: { version: 1, state: { step: 'approve' } },
      }),
    );
    expect(await worker.runOnce()).toBeUndefined();
    const actor = { kind: 'system' } as const;
    const queued = await Effect.runPromise(
      runtime.start(task, undefined, { runId: 'cancel-queued' }),
    );
    expect(await worker.cancel(queued)).toBe(true);
    await expect(Effect.runPromise(runtime.getSnapshot(queued))).resolves.toMatchObject({
      status: 'cancelled',
    });
    expect(await worker.runOnce()).toBeUndefined();
    const run = await Effect.runPromise(
      runtime.start(task, undefined, {
        trigger: { cause: 'system', actor },
      }),
    );
    const ref = { taskId: run.taskId, runId: run.runId };
    expect(await worker.runOnce()).toEqual(ref);
    expect(await worker.runOnce()).toBeUndefined();
    await expect(Effect.runPromise(runtime.getSnapshot(run))).resolves.toMatchObject({
      status: 'waiting',
      interaction: { id: 'customer-approval' },
    });
    await Effect.runPromise(
      runtime.respondToInteraction!(
        run,
        { interactionId: 'customer-approval', decision: 'approve' },
        { actor },
      ),
    );
    await expect(Effect.runPromise(runtime.getSnapshot(run))).resolves.toMatchObject({
      status: 'running',
    });
    expect(await worker.runOnce()).toEqual(ref);
    await expect(Effect.runPromise(runtime.getSnapshot(run))).resolves.toMatchObject({
      status: 'completed',
      result: 'approve',
    });
    const pending = await Effect.runPromise(
      runtime.start(task, undefined, {
        trigger: { cause: 'system', actor },
        runId: 'cancel-waiting',
      }),
    );
    const locking = await pool.connect();
    try {
      await locking.query('BEGIN');
      await locking.query(
        `SELECT 1 FROM ${taskTables.runs} WHERE task_id = $1 AND run_id = $2 FOR UPDATE`,
        [pending.taskId, pending.runId],
      );
      expect(await worker.runOnce()).toBeUndefined();
    } finally {
      await locking.query('ROLLBACK');
      locking.release();
    }
    await worker.runOnce();
    expect(await worker.cancel(pending)).toBe(true);
    await expect(Effect.runPromise(runtime.getSnapshot(pending))).resolves.toMatchObject({
      status: 'cancelled',
    });
    expect(await worker.runOnce()).toBeUndefined();
  });

  it.each(['reuse-running', 'skip-if-completed'] as const)(
    'enforces %s across storage instances and lifecycle transitions',
    async policy => {
      const first = storage();
      const second = storage();
      const admit = (store: ReturnType<typeof storage>, runId: string) =>
        Effect.runPromise(
          store.admit!({ taskId: 'Customer.sync', runId }, { key: 'delivery', policy }),
        );
      const contenders = await Promise.all([
        admit(first, 'candidate-a'),
        admit(second, 'candidate-b'),
      ]);
      expect(contenders.filter(result => result.created)).toHaveLength(1);
      expect(contenders[0].source.runId).toBe(contenders[1].source.runId);

      let active = contenders[0].source;
      for (const status of ['running', 'waiting'] as const) {
        await Effect.runPromise(first.update(active, { status }));
        const reused = await admit(second, `while-${status}`);
        expect(reused.created).toBe(false);
        expect(reused.source.runId).toBe(active.runId);
      }
      for (const status of ['failed', 'cancelled'] as const) {
        await Effect.runPromise(first.update(active, { status }));
        const replacement = await admit(second, `after-${status}`);
        expect(replacement.created).toBe(true);
        active = replacement.source;
      }
      await Effect.runPromise(first.update(active, { status: 'completed' }));
      const afterCompletion = await admit(second, 'after-completed');
      expect(afterCompletion.created).toBe(policy === 'reuse-running');
      expect(afterCompletion.source.runId).toBe(
        policy === 'reuse-running' ? 'after-completed' : active.runId,
      );
      await Effect.runPromise(
        first.update(afterCompletion.source, {
          status: 'failed',
          error: { code: 'task_effect_outcome_ambiguous', message: 'Reconciliation needed' },
        }),
      );
      const blocked = await admit(second, 'after-ambiguous');
      expect(blocked.created).toBe(false);
      expect(blocked.source.runId).toBe(afterCompletion.source.runId);
    },
  );

  it('atomically cancels an Event wait once', async () => {
    const store = storage();
    const ref = { taskId: 'TodoList.export', runId: 'cancel-run' };
    await Effect.runPromise(store.create({ ...ref, runtime: { name: 'langgraph' } }));
    await Effect.runPromise(
      store.update(ref, {
        status: 'waiting',
        checkpoint: {
          version: 1,
          state: { step: 'wait' },
          eventWait: {
            id: 'export-ready',
            kind: 'event',
            eventId: 'TodoListExportReady',
            eventVersion: 1,
            createdAt: '2026-10-14T00:00:00.000Z',
          },
        },
      }),
    );

    const discover = (taskIds: string[]) =>
      Effect.runPromise(store.listRunnableEventWaits('langgraph', taskIds));
    await expect(discover(['unregistered'])).resolves.toEqual([]);
    await expect(discover([ref.taskId])).resolves.toEqual([ref]);

    const outcomes = await Promise.all([
      Effect.runPromise(store.cancelEvent(ref, 'export-ready', 'cancelled')),
      Effect.runPromise(store.cancelEvent(ref, 'export-ready', 'cancelled')),
    ]);
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    await expect(discover([ref.taskId])).resolves.toEqual([]);
    await expect(Effect.runPromise(store.getSnapshot(ref))).resolves.toMatchObject({
      status: 'cancelled',
      waitingOn: undefined,
    });
  });

  it('returns canonical missing failures', async () => {
    await expect(
      Effect.runPromise(
        Effect.flip(storage().getSnapshot({ taskId: 'missing', runId: 'missing' })),
      ),
    ).resolves.toMatchObject({ reason: 'task_run_not_found' });
  });

  it('journals Vercel snapshots and rejects a stale completion after cancellation', async () => {
    const writer = storage();
    const reader = storage();
    const ref = { taskId: 'Vercel.export', runId: 'workflow-run' };
    await Effect.runPromise(writer.create({ ...ref, runtime: { name: 'vercel-workflow' } }));
    const subscribed = await Effect.runPromise(Deferred.make<void>());
    const controller = new AbortController();
    const observed = Effect.runPromise(
      reader.observeSnapshots(ref).pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.takeUntil(snapshot => snapshot.status === 'cancelled'),
        Stream.runCollect,
        Effect.timeout('5 seconds'),
      ),
      { signal: controller.signal },
    );
    try {
      await Effect.runPromise(Deferred.await(subscribed).pipe(Effect.timeout('5 seconds')));
      await Effect.runPromise(writer.updateIfStatus!(ref, 'queued', { status: 'running' }));
      await Effect.runPromise(writer.updateIfStatus!(ref, 'running', { status: 'cancelled' }));
      await expect(
        Effect.runPromise(
          writer.updateIfStatus!(ref, 'running', { status: 'completed', result: 'late' }),
        ),
      ).resolves.toBeUndefined();
      expect(Chunk.toReadonlyArray(await observed).map(snapshot => snapshot.status)).toEqual([
        'queued',
        'running',
        'cancelled',
      ]);
      await expect(Effect.runPromise(reader.getSnapshot(ref))).resolves.toMatchObject({
        status: 'cancelled',
        result: undefined,
      });
    } finally {
      controller.abort();
      await observed.catch(() => {});
    }
  });

  it('emits a batch in numeric journal order when snapshot sequences cross 9', async () => {
    await pool.query(`TRUNCATE "${resolveTaskObservationTableName(taskTables)}" RESTART IDENTITY`);
    const reader = storage();
    const ref = { taskId: 'Vercel.progress-order', runId: 'workflow-run' };
    await Effect.runPromise(reader.create({ ...ref, runtime: { name: 'vercel-workflow' } }));

    const subscribed = await Effect.runPromise(Deferred.make<void>());
    const controller = new AbortController();
    const observed = Effect.runPromise(
      reader.observeSnapshots(ref).pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.takeUntil(snapshot => snapshot.status === 'completed'),
        Stream.runCollect,
        Effect.timeout('5 seconds'),
      ),
      { signal: controller.signal },
    );
    const client = await pool.connect();
    let committed = false;
    try {
      await Effect.runPromise(Deferred.await(subscribed));
      await client.query('BEGIN');
      const writer = createPostgresTaskStorage({ pool: client, tables: taskTables });
      for (let phase = 1; phase <= 12; phase++) {
        await Effect.runPromise(
          writer.update(ref, {
            status: phase === 12 ? 'completed' : 'running',
            progress: { phase: String(phase) },
          }),
        );
      }
      await client.query('COMMIT');
      committed = true;
      expect(
        Chunk.toReadonlyArray(await observed).map(snapshot => snapshot.progress?.phase),
      ).toEqual([undefined, ...Array.from({ length: 12 }, (_, index) => String(index + 1))]);
    } finally {
      controller.abort();
      await observed.catch(() => {});
      if (!committed) await client.query('ROLLBACK');
      client.release();
    }
  });

  it.each(durableOperationConformanceCases)('satisfies the durable contract for %s', scenario =>
    verifyDurableOperationConformance(scenario, {
      open: (task, declarations) => {
        const runtime = createInProcessTaskRuntime({
          storage: storage(),
          deferExplicitExecution: true,
        });
        runtime.register?.(task);
        const worker = createPostgresTaskWorker({
          pool,
          tables: taskTables,
          tasks: [task],
          ...(declarations ? { events: { tables: eventTables, declarations } } : {}),
        });
        return {
          runtime,
          drive: async () => {
            await worker.runOnce();
          },
        };
      },
      publish: async (declaration, requestId) => {
        const runtime = createPostgresEventRuntime({ pool, tables: eventTables });
        const occurrence = await createEventApplication({
          runtime,
          declarations: [declaration],
        }).api.ingest(declaration, {
          payload: { requestId },
          correlation: { requestId },
          ingress: {
            provider: 'conformance',
            deliveryId: requestId,
            receivedAt: new Date().toISOString(),
          },
        });
        return occurrence.occurrenceId;
      },
      expireClaim: async ref => {
        // Move the persisted deadline without stopping the original worker.
        await pool.query(
          `UPDATE ${taskTables.runs} SET worker_lease_until = clock_timestamp() - interval '1 second'
           WHERE task_id = $1 AND run_id = $2`,
          [ref.taskId, ref.runId],
        );
      },
      cancel: ref => createPostgresTaskWorker({ pool, tables: taskTables, tasks: [] }).cancel(ref),
    }),
  );

  it('holds the Event writer lock after an empty claim until the Task transaction ends', async () => {
    const client = await pool.connect();
    const writerNamespace = `ontahi.events:${eventTables.occurrences}:${eventTables.subscriptions}:${eventTables.deliveries}`;
    const canAccept = async () => {
      const {
        rows: [row],
      } = await pool.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtext($1)) AS acquired',
        [writerNamespace],
      );
      return row?.acquired;
    };
    try {
      await client.query('BEGIN');
      const delivery = createTaskWorkerEventRuntime(client, {
        tables: eventTables,
      }).durableDelivery!;
      await delivery.register({ id: 'wait-lock', eventId: 'CustomerReady', eventVersion: 1 });
      await expect(
        delivery.claim('wait-lock', { consumerId: 'worker', leaseMs: 1000 }),
      ).resolves.toBeUndefined();
      await expect(canAccept()).resolves.toBe(false);
    } finally {
      await client.query('ROLLBACK').finally(() => client.release());
    }
    await expect(canAccept()).resolves.toBe(true);
  });

  it('waits for concurrent Event acceptance before resolving an elapsed deadline', async () => {
    const store = storage();
    const ref = { taskId: 'Customer.deadline-race', runId: 'run' };
    await Effect.runPromise(
      store.create({
        ...ref,
        runtime: {
          name: 'langgraph',
          executionLease: { token: 'owner', expiresAt: '2099-01-01T00:00:00.000Z' },
        },
      }),
    );
    await Effect.runPromise(
      store.update(ref, {
        status: 'waiting',
        checkpoint: {
          version: 1,
          state: { step: 'resume' },
          eventWait: {
            id: 'ready',
            kind: 'event',
            eventId: 'CustomerReady',
            eventVersion: 1,
            createdAt: '2020-01-01T00:00:00.000Z',
            timeoutAt: '2020-01-01T00:01:00.000Z',
            onTimeout: 'continue',
          },
        },
      }),
    );
    const source = await Effect.runPromise(store.loadSource(ref));
    const poll = createPostgresTaskEventDeadlinePoller({
      pool,
      tables: taskTables,
      events: eventTables,
    });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const accepted = await createTaskWorkerEventRuntime(client, {
        tables: eventTables,
        now: () => new Date('2020-01-01T00:00:30.000Z'),
      }).accept({ kind: 'event-emission', eventId: 'CustomerReady', eventVersion: 1, payload: {} });
      const result = Effect.runPromise(poll(source));
      try {
        await vi.waitFor(
          async () => {
            const {
              rows: [row],
            } = await pool.query<{ blocked: boolean }>(
              `
            SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE wait_event = 'advisory'
              AND $1 = ANY(pg_blocking_pids(pid))) AS blocked
          `,
              [
                (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
                  .pid,
              ],
            );
            expect(row?.blocked).toBe(true);
          },
          { timeout: 5000 },
        );
        await client.query('COMMIT');
        await expect(result).resolves.toMatchObject({ status: 'running' });
        await expect(Effect.runPromise(store.loadSource(ref))).resolves.toMatchObject({
          checkpoint: {
            timerResume: true,
            eventOccurrence: { occurrenceId: accepted.occurrenceId },
          },
        });
      } finally {
        await client.query('ROLLBACK');
        await result.catch(() => undefined);
      }
    } finally {
      client.release();
    }
  });

  it.each(['event', 'deadline'] as const)(
    'resumes the same Event-or-timeout run once when the %s wins',
    async winner => {
      const Ready = defineEvent({
        id: 'CustomerRaceReady',
        version: 1,
        description: 'The customer is ready.',
        payload: graphSchema.object({ customerId: graphSchema.string() }),
      });
      const resume = vi.fn((eventId: string | undefined) => eventId ?? 'timed-out');
      const task = defineTask<undefined, string>({
        id: 'Customer.eventOrTimeout',
        execution: defineTaskExecution<undefined, { step: string }, string>({
          initial: () => ({ step: 'wait' }),
          steps: {
            wait: {
              run: () =>
                Effect.succeed({
                  kind: 'event',
                  state: { step: 'resume' },
                  event: { declaration: Ready, timeoutMs: 2000, onTimeout: 'continue' },
                }),
            },
            resume: {
              run: ({ event }) =>
                Effect.succeed({ kind: 'complete', result: resume(event?.occurrenceId) }),
            },
          },
        }),
        run: () => Effect.dieMessage('Explicit execution required'),
      });
      const createWorker = () =>
        createPostgresTaskWorker({
          pool,
          tables: taskTables,
          tasks: [task],
          events: { declarations: [Ready], tables: eventTables },
        });
      const api = createInProcessTaskRuntime({ storage: storage(), deferExplicitExecution: true });
      const run = await Effect.runPromise(api.start(task, undefined));
      const ref = { taskId: run.taskId, runId: run.runId };
      const first = createWorker();
      const second = createWorker();
      expect(await first.runOnce()).toEqual(ref);
      const pending = await Effect.runPromise(api.getSnapshot(ref));
      expect(pending).toMatchObject({
        status: 'waiting',
        waitingOn: { kind: 'event', onTimeout: 'continue' },
      });
      const dueAt = pending.waitingOn?.kind === 'event' ? pending.waitingOn.timeoutAt! : '';
      const events = createEventApplication({
        runtime: createPostgresEventRuntime({ pool, tables: eventTables }),
        declarations: [Ready],
      }).api;
      const ingest = () =>
        events.ingest(Ready, {
          payload: { customerId: 'customer-1' },
          ingress: { provider: 'fixture', receivedAt: new Date().toISOString() },
        });

      expect(await second.runOnce()).toBeUndefined();
      expect(resume).not.toHaveBeenCalled();
      const early = winner === 'event' ? await ingest() : undefined;
      if (early) expect(Date.parse(early.occurredAt)).toBeLessThan(Date.parse(dueAt));
      // Both workers first see the ready candidates after the deadline.
      await vi.waitFor(
        async () => {
          const {
            rows: [clock],
          } = await pool.query<{ due: boolean }>(
            'SELECT clock_timestamp() >= $1::timestamptz AS due',
            [dueAt],
          );
          expect(clock?.due).toBe(true);
        },
        { timeout: 5000 },
      );
      const late = await ingest();
      expect(Date.parse(late.occurredAt)).toBeGreaterThanOrEqual(Date.parse(dueAt));
      const outcomes = await Promise.all([first.runOnce(), second.runOnce()]);
      expect(outcomes.filter(Boolean)).toEqual([ref]);
      expect(resume).toHaveBeenCalledExactlyOnceWith(early?.occurrenceId);
      await expect(Effect.runPromise(api.getSnapshot(ref))).resolves.toMatchObject({
        status: 'completed',
        result: early?.occurrenceId ?? 'timed-out',
      });
      await ingest();
      expect(await second.runOnce()).toBeUndefined();
      expect(resume).toHaveBeenCalledOnce();
    },
  );

  it.each(['while waiting', 'after persisting the claim', 'after timeout cleanup fails'] as const)(
    'resumes a retained Event once after restarting the queue worker %s',
    async restart => {
      const Ready = defineEvent({
        id: 'CustomerReady',
        version: 1,
        description: 'The remote customer is ready.',
        payload: graphSchema.object({ customerId: graphSchema.string() }),
      });
      const continued = vi.fn();
      const task = defineTask<{ requestId: string }, string>({
        id: 'Customer.awaitReady',
        execution: defineTaskExecution<{ requestId: string }, { step: 'wait' }, string>({
          initial: () => ({ step: 'wait' }),
          steps: {
            wait: {
              run: ({ input, state, event }) =>
                Effect.sync(() => {
                  if (event) {
                    continued(event.occurrenceId);
                    return {
                      kind: 'complete',
                      result: (event.payload as { customerId: string }).customerId,
                    };
                  }
                  return {
                    kind: 'event',
                    state,
                    event: {
                      id: 'ready',
                      declaration: Ready,
                      correlation: { requestId: input.requestId },
                    },
                  };
                }),
            },
          },
        }),
        run: () => Effect.dieMessage('Explicit execution required'),
      });
      const createWorker = () =>
        createPostgresTaskWorker({
          pool,
          tables: taskTables,
          tasks: [task],
          events: { declarations: [Ready], tables: eventTables },
        });
      const api = createInProcessTaskRuntime({ storage: storage(), deferExplicitExecution: true });
      const run = await Effect.runPromise(api.start(task, { requestId: 'request-1' }));
      const ref = { taskId: run.taskId, runId: run.runId };
      expect(await createWorker().runOnce()).toEqual(ref);
      await expect(Effect.runPromise(api.getSnapshot(run))).resolves.toMatchObject({
        status: 'waiting',
        waitingOn: { kind: 'event', eventId: Ready.id },
      });
      expect(continued).not.toHaveBeenCalled();

      if (restart === 'after timeout cleanup fails') {
        const worker = createWorker();
        expect(await worker.runOnce()).toBeUndefined();
        const store = storage();
        const source = await Effect.runPromise(store.loadSource(ref));
        await Effect.runPromise(
          store.update(ref, {
            checkpoint: {
              ...source.checkpoint!,
              eventWait: { ...source.checkpoint!.eventWait!, timeoutAt: new Date(0).toISOString() },
            },
          }),
        );
        await pool.query(`
          CREATE FUNCTION reject_event_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'Injected Event cleanup failure'; END
          $$;
          CREATE TRIGGER reject_event_cleanup BEFORE UPDATE OF active ON ${eventTables.subscriptions}
            FOR EACH ROW WHEN (NEW.active = false) EXECUTE FUNCTION reject_event_cleanup();
        `);
        try {
          await expect(worker.runOnce()).rejects.toMatchObject({ reason: 'task_failed' });
          await expect(Effect.runPromise(api.getSnapshot(run))).resolves.toMatchObject({
            status: 'waiting',
          });
        } finally {
          await pool.query(`
            DROP TRIGGER reject_event_cleanup ON ${eventTables.subscriptions};
            DROP FUNCTION reject_event_cleanup();
          `);
        }
        expect(await worker.runOnce()).toEqual(ref);
        await expect(Effect.runPromise(api.getSnapshot(run))).resolves.toMatchObject({
          status: 'failed',
          error: { code: 'task_event_wait_timed_out' },
        });
        return;
      }

      // No worker or subscription is active when the external delivery arrives.
      const producer = createPostgresEventRuntime({ pool, tables: eventTables });
      const events = createEventApplication({ runtime: producer, declarations: [Ready] }).api;
      const ingest = (requestId: string, deliveryId: string, customerId: string) =>
        events.ingest(Ready, {
          payload: { customerId },
          correlation: { requestId },
          ingress: { provider: 'fixture', deliveryId, receivedAt: new Date().toISOString() },
        });
      await ingest('unrelated', 'other-delivery', 'wrong-customer');
      const first = await ingest('request-1', 'duplicate-delivery', 'customer-1');
      const duplicate = await ingest('request-1', 'duplicate-delivery', 'customer-1');
      expect(duplicate.occurrenceId).not.toBe(first.occurrenceId);

      if (restart === 'after persisting the claim') {
        const waiting = await Effect.runPromise(storage().loadSource(ref));
        const checkpoint = waiting.checkpoint!;
        const wait = checkpoint.eventWait!;
        const subscriptionId = taskEventWaitSubscriptionId(ref, wait.id);
        const delivery = producer.durableDelivery!;
        await delivery.register({
          id: subscriptionId,
          eventId: wait.eventId,
          eventVersion: wait.eventVersion,
          correlation: wait.correlation,
        });
        const claim = (await delivery.claim(subscriptionId, {
          consumerId: 'stopped-worker',
          leaseMs: 10_000,
        }))!;
        await Effect.runPromise(
          storage().claimEvent(ref, wait.id, {
            version: 1,
            state: checkpoint.state,
            eventOccurrence: claim.delivery.occurrence,
            eventResume: createTaskEventResume(wait, claim),
          }),
        );
        // The Task owns its continuation even though the original worker never acknowledged.
      }

      const outcomes = await Promise.all([createWorker().runOnce(), createWorker().runOnce()]);
      expect(outcomes.filter(Boolean)).toEqual([ref]);
      expect(continued).toHaveBeenCalledExactlyOnceWith(first.occurrenceId);
      await expect(
        producer.deliveryInspection!.inspect(taskEventWaitSubscriptionId(ref, 'ready'), {
          states: ['acknowledged'],
          limit: 10,
        }),
      ).resolves.toEqual([expect.objectContaining({ occurrenceId: first.occurrenceId })]);
      await expect(Effect.runPromise(api.getSnapshot(run))).resolves.toMatchObject({
        status: 'completed',
        result: 'customer-1',
      });

      await ingest('request-1', 'duplicate-delivery', 'customer-1');
      expect(await createWorker().runOnce()).toBeUndefined();
      expect(continued).toHaveBeenCalledTimes(1);
    },
  );

  it('resumes a Todo Event wait after recreating both PostgreSQL-backed runtimes', async () => {
    const ExportReady = defineEvent({
      id: 'TodoListExportReady',
      version: 1,
      description: 'A requested Todo list export is ready.',
      payload: graphSchema.object({ requestId: graphSchema.string(), url: graphSchema.string() }),
    });
    const exportTask = defineTask({
      id: 'TodoList.export',
      execution: defineTaskExecution<{ requestId: string }, { step: 'wait' }, { url: string }>({
        initial: () => ({ step: 'wait' }),
        steps: {
          wait: defineTaskExecutionStep({
            run: ({ input, state, event }) =>
              Effect.succeed(
                event
                  ? {
                      kind: 'complete' as const,
                      result: { url: (event.payload as { url: string }).url },
                    }
                  : {
                      kind: 'event' as const,
                      state,
                      event: {
                        id: `export:${input.requestId}`,
                        declaration: ExportReady,
                        correlation: { requestId: input.requestId },
                      },
                    },
              ),
          }),
        },
      }),
      run: () => Effect.dieMessage('Explicit execution must run.'),
    });
    const firstEvents = createPostgresEventRuntime({ pool, tables: eventTables });
    const first = createInProcessTaskRuntime({
      storage: storage(),
      events: { runtime: firstEvents, declarations: [ExportReady] },
    });
    const run = await Effect.runPromise(
      first.start(exportTask, { requestId: 'restart-request' }, { runId: 'restart-run' }),
    );
    await vi.waitFor(async () => {
      await expect(Effect.runPromise(first.getSnapshot(run))).resolves.toMatchObject({
        status: 'waiting',
        waitingOn: { eventId: ExportReady.id },
      });
    });

    const recoveredEvents = createPostgresEventRuntime({ pool, tables: eventTables });
    const recovered = createInProcessTaskRuntime({
      storage: storage(),
      events: { runtime: recoveredEvents, declarations: [ExportReady] },
    });
    recovered.register?.(exportTask);
    await Effect.runPromise(recovered.getSnapshot(run));
    await createEventApplication({
      declarations: [ExportReady],
      runtime: recoveredEvents,
    }).api.ingest(ExportReady, {
      payload: {
        requestId: 'restart-request',
        url: 'https://example.test/restarted-export.json',
      },
      correlation: { requestId: 'restart-request' },
      ingress: {
        provider: 'postgres-restart-fixture',
        receivedAt: '2026-10-14T00:01:00.000Z',
        deliveryId: 'restart-delivery',
      },
    });
    await vi.waitFor(async () => {
      await expect(Effect.runPromise(recovered.getSnapshot(run))).resolves.toMatchObject({
        status: 'completed',
        result: { url: 'https://example.test/restarted-export.json' },
      });
    });
  });
});
