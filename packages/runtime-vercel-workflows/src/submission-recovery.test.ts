import { createInMemoryTaskStorage } from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';
import { expect, it, vi } from 'vitest';

import { createVercelWorkflowTaskRuntime } from './runtime.js';

vi.mock('server-only', () => ({}));

const provider = vi.hoisted(() => ({
  getRun: vi.fn(),
  getWorld: vi.fn(),
  start: vi.fn(),
}));
vi.mock('workflow/runtime', () => ({ getWorld: provider.getWorld }));
vi.mock('workflow/api', () => ({ getRun: provider.getRun, start: provider.start }));

it('journals the actual request before creation and replays its identity after a lost queue response', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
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
  } finally {
    vi.useRealTimers();
  }
});
