import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { createInMemoryTaskStorage } from './memory-store.js';
import {
  applyTaskRunSourcePatch,
  createTaskStorageAdapter,
  type TaskStorageAdapterOperations,
} from './storage-adapter.js';
import type { TaskRunCreateInput, TaskRunSource } from './types.js';

const source = (): TaskRunSource => ({
  taskId: 'TodoList.export',
  runId: 'run-1',
  status: 'waiting',
  input: { private: true },
  trigger: { cause: 'user_request', actor: { kind: 'user', id: 'user-1' } },
  progress: { phase: 'waiting', percent: 10 },
  checkpoint: {
    version: 1,
    state: { step: 'approval' },
    interaction: {
      id: 'approval',
      kind: 'approval',
      prompt: 'Continue?',
      proposal: { id: 'proposal', summary: 'Continue.', requests: [{}] },
      createdAt: '2026-10-15T00:00:00.000Z',
    },
  },
  updatedAt: '2026-10-15T00:00:00.000Z',
});

it('lets only one in-memory consumer claim a pending timer identity', async () => {
  const store = createInMemoryTaskStorage();
  const ref = { taskId: 'TodoList.timer', runId: 'run-1' };
  const checkpoint = { version: 1 as const, state: { step: 'resume' } };
  const timer = { id: 'current', dueAtMs: Date.now() };
  await Effect.runPromise(store.create(ref));
  await Effect.runPromise(
    store.update(ref, {
      status: 'waiting',
      checkpoint: { ...checkpoint, timer },
    }),
  );
  await expect(
    Effect.runPromise(store.claimTimer!(ref, 'stale', checkpoint)),
  ).resolves.toBeUndefined();
  const outcomes = await Promise.all([
    Effect.runPromise(store.claimTimer!(ref, timer.id, checkpoint)),
    Effect.runPromise(store.claimTimer!(ref, timer.id, checkpoint)),
  ]);
  expect(outcomes.filter(Boolean)).toEqual([expect.objectContaining({ status: 'running' })]);
});

describe('Task Storage adapter facade', () => {
  it('projects promise operations through the complete Effect contract', async () => {
    const persisted = source();
    const operations = {
      async admit(input: TaskRunCreateInput) {
        return { source: await this.create(input), created: true };
      },
      create: vi.fn(async (_input: TaskRunCreateInput) => persisted),
      update: vi.fn(async () => persisted),
      updateIfStatus: vi.fn<NonNullable<TaskStorageAdapterOperations['updateIfStatus']>>(
        async () => persisted,
      ),
      claim: vi.fn(async () => persisted),
      cancelEvent: vi.fn(async () => persisted),
      load: vi.fn(async () => persisted),
      listRecent: vi.fn(async () => [persisted]),
      listRecentForActor: vi.fn(async () => [persisted]),
      listBySubject: vi.fn(async () => [persisted]),
    };
    const storage = createTaskStorageAdapter(operations);
    const ref = { taskId: persisted.taskId, runId: persisted.runId };

    await expect(
      Effect.runPromise(storage.admit!(ref, { policy: 'reuse-running', key: 'request' })),
    ).resolves.toEqual({ source: persisted, created: true });
    await expect(Effect.runPromise(storage.create(ref))).resolves.toBe(persisted);
    await expect(
      Effect.runPromise(storage.update(ref, { status: 'running' })),
    ).resolves.toMatchObject({ taskId: ref.taskId, status: 'waiting' });
    const expected = { runtime: persisted.runtime };
    const patch = { status: 'cancelled' } as const;
    await expect(
      Effect.runPromise(storage.updateIfStatus!(ref, 'waiting', patch, expected)),
    ).resolves.toMatchObject({ status: 'waiting' });
    expect(operations.updateIfStatus).toHaveBeenCalledWith(ref, 'waiting', patch, expected);
    operations.updateIfStatus.mockResolvedValueOnce(undefined);
    await expect(
      Effect.runPromise(storage.updateIfStatus!(ref, 'running', patch)),
    ).resolves.toBeUndefined();
    await Effect.runPromise(storage.claimInteraction(ref, 'approval', persisted.checkpoint!));
    await Effect.runPromise(storage.claimEvent(ref, 'event-wait', persisted.checkpoint!));
    await Effect.runPromise(storage.cancelEvent(ref, 'event-wait', 'cancelled'));
    await Effect.runPromise(storage.attachRuntimeRef(ref, { name: 'test', runId: 'provider-run' }));
    await Effect.runPromise(storage.get(ref));
    await Effect.runPromise(storage.getSnapshot(ref));
    await expect(Effect.runPromise(storage.loadSource(ref))).resolves.toBe(persisted);
    await expect(Effect.runPromise(storage.listRecent())).resolves.toMatchObject([
      { taskId: ref.taskId, trigger: persisted.trigger },
    ]);
    await Effect.runPromise(storage.listRecentForActor(persisted.trigger.actor!));
    await Effect.runPromise(
      storage.listBySubject({ subject: { type: 'fixture', id: 'subject-1' }, limit: 20 }),
    );

    expect(operations.claim).toHaveBeenNthCalledWith(
      1,
      ref,
      'interaction',
      'approval',
      persisted.checkpoint,
    );
    expect(operations.claim).toHaveBeenNthCalledWith(
      2,
      ref,
      'eventWait',
      'event-wait',
      persisted.checkpoint,
    );
  });

  it('normalizes unknown failures and preserves canonical failures', async () => {
    const failure = new Error('database unavailable');
    const canonical = { reason: 'task_run_not_found', message: 'Missing.' };
    const storage = createTaskStorageAdapter({
      create: async () => {
        throw failure;
      },
      update: async () => source(),
      claim: async () => undefined,
      cancelEvent: async () => undefined,
      load: async () => {
        throw canonical;
      },
      listRecent: async () => [],
      listRecentForActor: async () => [],
      listBySubject: async () => [],
    });

    await expect(
      Effect.runPromise(Effect.flip(storage.create({ taskId: 'task', runId: 'run' }))),
    ).resolves.toMatchObject({
      reason: 'task_run_store_failed',
      cause: 'database unavailable',
    });
    await expect(
      Effect.runPromise(Effect.flip(storage.get({ taskId: 'task', runId: 'run' }))),
    ).resolves.toBe(canonical);
  });

  it('materializes patch semantics before provider serialization', () => {
    expect(
      applyTaskRunSourcePatch(
        source(),
        {
          progress: { percent: 50 },
          checkpoint: undefined,
          result: { url: 'https://example.test/export.json' },
        },
        '2026-10-15T00:01:00.000Z',
      ),
    ).toMatchObject({
      input: { private: true },
      progress: { phase: 'waiting', percent: 50 },
      checkpoint: undefined,
      result: { url: 'https://example.test/export.json' },
      updatedAt: '2026-10-15T00:01:00.000Z',
    });
  });
});
