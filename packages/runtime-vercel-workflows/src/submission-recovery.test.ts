import { serialize } from 'node:v8';

import { configureServerRuntime, resetServerRuntimeForTests } from '@ontahi/core/runtime/server';
import { createInMemoryTaskStorage } from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';
import { beforeEach, expect, it, vi } from 'vitest';

import { createVercelWorkflowTaskRuntime } from './runtime.js';

vi.mock('server-only', () => ({}));

const provider = vi.hoisted(() => ({
  getRun: vi.fn(),
  getWorld: vi.fn(),
  start: vi.fn(),
}));
vi.mock('workflow/runtime', () => ({ getWorld: provider.getWorld }));
vi.mock('workflow/api', () => ({ getRun: provider.getRun, start: provider.start }));

beforeEach(() => vi.resetAllMocks());

it('journals the actual request before creation and replays its identity after a lost queue response', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const enqueueTrace = { traceId: '1'.repeat(32), spanId: '2'.repeat(16), traceFlags: 1 };
  const span = {};
  const withSpan = vi.fn(async (_name, _options, run) => run(span));
  const markSuccess = vi.fn();
  const markFailure = vi.fn();
  configureServerRuntime({
    telemetry: {
      captureTraceContext: () => enqueueTrace,
      getRuntimeAttributes: () => ({}),
      withSpan,
      markSuccess,
      markFailure,
    },
  });
  try {
    const memory = createInMemoryTaskStorage();
    const task = { id: 'fixture.journal', run: () => Effect.succeed(undefined) };
    const ref = { taskId: task.id, runId: 'original' };
    const providerRunId = 'wrun-recorded';
    const input = new Uint8Array([11, 0, 29]);
    const storage = {
      ...memory,
      readTimerClock: () => Effect.sync(Date.now),
      listRunnableSubmissions: vi.fn(() => Effect.succeed([ref])),
    };
    let status: string | undefined;
    provider.getRun.mockImplementation(() => ({
      get exists() {
        return Promise.resolve(status !== undefined);
      },
      get status() {
        return Promise.resolve(status);
      },
    }));
    const createEvent = vi.fn(async () => {
      const source = await Effect.runPromise(storage.loadSource(ref));
      expect(source.runtime?.submissionJournal?.runId).toBe(providerRunId);
      status = 'pending';
    });
    const enqueue = vi
      .fn()
      .mockRejectedValueOnce(new Error('queue response lost'))
      .mockResolvedValueOnce({ messageId: 'replacement-delivery' });
    provider.getWorld.mockReturnValue({ events: { create: createEvent }, queue: enqueue });
    provider.start.mockImplementation(async (_workflow, args, options) => {
      expect(args).toEqual([ref]);
      const [creation] = await Promise.allSettled([
        options.world.events.create(providerRunId, {
          eventType: 'run_created',
          eventData: { input },
        }),
        options.world.queue('workflow-queue', { runId: providerRunId, runInput: { input } }),
      ]);
      if (creation.status === 'rejected') throw creation.reason;
    });
    const config = {
      taskRunStore: storage,
      resolveWorkflow: () => async () => undefined,
      submissionLeaseMs: 1_000,
      submissionRecovery: true,
    };
    const first = createVercelWorkflowTaskRuntime(config);
    const admission = { key: 'callback', policy: 'skip-if-completed' as const };
    await expect(
      Effect.runPromise(Effect.flip(first.start(task, undefined, { ...ref, admission }))),
    ).resolves.toMatchObject({ reason: 'task_effect_outcome_ambiguous' });
    expect((await Effect.runPromise(storage.listRecent()))[0]?.runtime).not.toHaveProperty(
      'submissionJournal',
    );

    const replacement = createVercelWorkflowTaskRuntime(config);
    const poll = () => Effect.runPromise(replacement.runSubmissionsOnce!([task.id]));
    expect(await poll()).toEqual({ attached: 0, failures: [] });
    vi.setSystemTime(Date.now() + 1_000);
    expect(await poll()).toEqual({ attached: 1, failures: [] });
    expect(storage.listRunnableSubmissions).toHaveBeenCalledWith('vercel-workflow', [task.id], 25);
    expect(provider.start).toHaveBeenCalledTimes(1);
    expect(createEvent).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls).toEqual([
      ['workflow-queue', { runId: providerRunId, runInput: { input } }],
      ['workflow-queue', { runId: providerRunId, runInput: { input } }],
    ]);
    expect((await Effect.runPromise(storage.loadSource(ref))).runtime).toEqual({
      name: 'vercel-workflow',
      runId: providerRunId,
    });
    expect(await poll()).toEqual({ attached: 0, failures: [] });
    expect(withSpan.mock.calls.map(([name, options]) => [name, options])).toEqual(
      Array.from({ length: 2 }, () => [
        'ontahi.runtime.task.submission',
        {
          attributes: { 'ontahi.task.runtime': 'vercel-workflow' },
          links: [enqueueTrace],
        },
      ]),
    );
    expect(markSuccess).toHaveBeenCalledExactlyOnceWith(span);
    expect(markFailure).toHaveBeenCalledOnce();
  } finally {
    resetServerRuntimeForTests();
    vi.useRealTimers();
  }
});

const recoveredFixture = async (existingStatus: 'queued' | 'completed' = 'queued') => {
  const memory = createInMemoryTaskStorage();
  const ref = { taskId: 'fixture.journal', runId: 'existing-task' };
  const runId = 'wrun-existing';
  const request = {
    creation: [runId, { eventType: 'run_created' }],
    dispatch: ['workflow-queue', { runId }],
  };
  await Effect.runPromise(
    memory.create({
      ...ref,
      runtime: {
        name: 'vercel-workflow',
        submissionPending: true,
        submissionProtocol: 'journal-v1',
        submissionJournal: { runId, payload: serialize(request).toString('base64') },
      },
    }),
  );
  if (existingStatus === 'completed') {
    await Effect.runPromise(memory.update(ref, { status: 'completed', result: 'kept result' }));
  }
  const storage = {
    ...memory,
    readTimerClock: () => Effect.sync(Date.now),
    listRunnableSubmissions: () => Effect.succeed([ref]),
  };
  const runtime = createVercelWorkflowTaskRuntime({
    taskRunStore: storage,
    resolveWorkflow: () => undefined,
    submissionRecovery: true,
  });
  const create = vi.fn(async () => undefined);
  const queue = vi.fn(async () => undefined);
  provider.getWorld.mockReturnValue({ events: { create }, queue });
  const poll = () => Effect.runPromise(runtime.runSubmissionsOnce!([ref.taskId]));
  return { ref, runId, storage, create, queue, poll };
};

it('links a completed Task without overwriting its result or dispatching again', async () => {
  const { ref, runId, storage, create, queue, poll } = await recoveredFixture('completed');
  provider.getRun.mockReturnValue({
    exists: Promise.resolve(true),
    status: Promise.resolve('pending'),
  });
  expect(await poll()).toEqual({ attached: 1, failures: [] });
  expect(await Effect.runPromise(storage.loadSource(ref))).toMatchObject({
    status: 'completed',
    result: 'kept result',
    runtime: { name: 'vercel-workflow', runId },
  });
  expect(create).not.toHaveBeenCalled();
  expect(queue).not.toHaveBeenCalled();
});

it('attaches an already-failed Workflow and records failure without an observer', async () => {
  const { ref, runId, storage, create, queue, poll } = await recoveredFixture();
  provider.getRun.mockReturnValue({
    exists: Promise.resolve(true),
    status: Promise.resolve('failed'),
  });
  expect(await poll()).toEqual({ attached: 1, failures: [] });
  expect(await Effect.runPromise(storage.loadSource(ref))).toMatchObject({
    status: 'failed',
    error: { code: 'task_runtime_failed' },
    runtime: { name: 'vercel-workflow', runId },
  });
  expect(create).not.toHaveBeenCalled();
  expect(queue).not.toHaveBeenCalled();
});

it.each(['created', 'conflict', 'unknown'] as const)(
  'handles a missing provider run when creation outcome is %s',
  async outcome => {
    const { ref, runId, storage, create, queue, poll } = await recoveredFixture();
    provider.getRun.mockReturnValue({
      get exists() {
        return Promise.resolve(outcome === 'conflict' && create.mock.calls.length > 0);
      },
      status: Promise.resolve('pending'),
    });
    if (outcome !== 'created') {
      const error = new Error('create was rejected');
      if (outcome === 'conflict') error.name = 'EntityConflictError';
      create.mockRejectedValue(error);
    }
    const result = await poll();
    expect(create).toHaveBeenCalledExactlyOnceWith(runId, { eventType: 'run_created' });
    if (outcome === 'unknown') {
      expect(result).toMatchObject({
        attached: 0,
        failures: [{ ref, error: { reason: 'task_effect_outcome_ambiguous' } }],
      });
      expect(queue).not.toHaveBeenCalled();
      expect(
        (await Effect.runPromise(storage.loadSource(ref))).runtime?.submissionJournal?.runId,
      ).toBe(runId);
    } else {
      expect(result).toEqual({ attached: 1, failures: [] });
      expect(queue).toHaveBeenCalledExactlyOnceWith('workflow-queue', { runId });
    }
  },
);
