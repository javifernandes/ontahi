import { type TaskDefinition } from '@ontahi/core/runtime/operation-host';
import { createInMemoryTaskStorage } from '@ontahi/core/runtime/server/tasks';
import { Deferred, Effect } from 'effect';
import { expect, it, vi } from 'vitest';

import { createBrowserCheckpointExecutor } from './checkpoint-executor.js';

const fixture = async (
  step: Effect.Effect<void>,
  publish: () => Promise<void>,
  configure?: (storage: ReturnType<typeof createInMemoryTaskStorage>) => void,
  leaseMs?: number,
  authorizeRun?: () => boolean,
) => {
  const storage = createInMemoryTaskStorage();
  configure?.(storage);
  const started = await Effect.runPromise(Deferred.make<void>());
  const task: TaskDefinition<undefined, string> = {
    id: 'Fixture.run',
    run: () => Effect.dieMessage('Expected explicit execution'),
    execution: {
      initial: () => ({ step: 'run' }),
      steps: {
        run: {
          run: () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.zipRight(step),
              Effect.as({ kind: 'complete', result: 'done' }),
            ),
        },
      },
    },
  };
  const run = await Effect.runPromise(
    storage.create({
      taskId: task.id,
      runId: 'run',
      checkpoint: { version: 1, state: { step: 'run' } },
    }),
  );
  const executor = createBrowserCheckpointExecutor({
    task,
    storage,
    publish,
    readInput: () => undefined,
    leaseMs,
    authorizeRun,
  });
  executor.resume(run.runId);
  await Effect.runPromise(Deferred.await(started));
  return { executor, storage, run, task };
};

it('interrupts an active checkpoint step and persists cancellation before publication', async () => {
  const publish = vi.fn(async () => {});
  const interrupted = vi.fn();
  const { executor, storage, run } = await fixture(
    Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(interrupted))),
    publish,
  );
  expect(await executor.cancel(run.runId)).toBe(true);
  await vi.waitFor(() => expect(executor.running).toBe(0));
  expect(interrupted).toHaveBeenCalledOnce();
  expect(publish).not.toHaveBeenCalled();
  expect(await Effect.runPromise(storage.loadSource(run))).toMatchObject({
    status: 'cancelled',
    checkpoint: undefined,
  });
});

it('lets an in-flight publication finish once it crossed the cancellation boundary', async () => {
  let complete!: () => void;
  const publish = vi.fn(
    () =>
      new Promise<void>(resolve => {
        complete = resolve;
      }),
  );
  const { executor, storage, run } = await fixture(Effect.void, publish);
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
  expect(await executor.cancel(run.runId)).toBe(false);
  complete();
  await vi.waitFor(() => expect(executor.running).toBe(0));
  expect(await Effect.runPromise(storage.getSnapshot(run))).toMatchObject({
    status: 'completed',
    result: 'done',
  });
});

it('continues the active step when the cancellation transaction fails', async () => {
  const gate = await Effect.runPromise(Deferred.make<void>());
  const publish = vi.fn(async () => {});
  const { executor, storage, run } = await fixture(Deferred.await(gate), publish, storage => {
    const update = storage.updateIfStatus!;
    storage.updateIfStatus = (ref, status, patch, expected) =>
      patch.status === 'cancelled'
        ? Effect.fail({ reason: 'task_run_store_failed', message: 'Cancellation write failed' })
        : update(ref, status, patch, expected);
  });
  await expect(executor.cancel(run.runId)).rejects.toBeDefined();
  await Effect.runPromise(Deferred.succeed(gate, undefined));
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(executor.running).toBe(0));
  expect((await Effect.runPromise(storage.getSnapshot(run))).status).toBe('completed');
});

it('rejects cancellation from a replacement after the publishing lease expired', async () => {
  const gate = await Effect.runPromise(Deferred.make<void>());
  const publish = vi.fn(() => Effect.runPromise(Deferred.await(gate)));
  const { executor, storage, run, task } = await fixture(Effect.void, publish);
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
  const source = await Effect.runPromise(storage.loadSource(run));
  expect(source.runtime?.publicationPending).toBe(true);
  await Effect.runPromise(
    storage.update(run, {
      runtime: {
        ...source.runtime!,
        executionLease: {
          ...source.runtime!.executionLease!,
          expiresAt: new Date(0).toISOString(),
        },
      },
    }),
  );
  const replacement = createBrowserCheckpointExecutor({
    task,
    storage,
    publish,
    readInput: () => undefined,
  });
  expect(await replacement.cancel(run.runId)).toBe(false);
  await Effect.runPromise(Deferred.succeed(gate, undefined));
  await vi.waitFor(() => expect(executor.running).toBe(0));
  expect((await Effect.runPromise(storage.loadSource(run))).runtime?.publicationPending).toBe(true);
});

it('reacquires the same run after a transient heartbeat write failure', async () => {
  let spins = 0;
  const publish = vi.fn(async () => {});
  const { executor, storage, run } = await fixture(
    Effect.suspend(() => (++spins === 1 ? Effect.never : Effect.void)),
    publish,
    storage => {
      const update = storage.updateIfStatus!;
      let failRenewal = true;
      storage.updateIfStatus = (ref, status, patch, expected) => {
        if (failRenewal && patch.runtime && !patch.status && !patch.runtime.publicationPending) {
          failRenewal = false;
          return Effect.fail({
            reason: 'task_run_store_failed',
            message: 'Transient renewal failure',
          });
        }
        return update(ref, status, patch, expected);
      };
    },
    180,
  );
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(executor.running).toBe(0));
  expect(spins).toBe(2);
  expect((await Effect.runPromise(storage.getSnapshot(run))).status).toBe('completed');
});

it('rechecks host authority after the step and before publication', async () => {
  let authorized = true;
  const publish = vi.fn(async () => {});
  const { executor, storage, run } = await fixture(
    Effect.sync(() => {
      authorized = false;
    }),
    publish,
    undefined,
    undefined,
    () => authorized,
  );
  await vi.waitFor(() => expect(executor.running).toBe(0));
  expect(publish).not.toHaveBeenCalled();
  expect(await Effect.runPromise(storage.getSnapshot(run))).toMatchObject({
    status: 'failed',
    error: { code: 'task_execution_access_denied' },
  });
});

it('replays a publisher after a typed provider failure and keeps terminal outcome separate', async () => {
  const publish = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce({
      reason: 'provider_unavailable',
      message: 'Temporary failure',
    })
    .mockResolvedValueOnce(undefined);
  const { executor, storage, run } = await fixture(Effect.void, publish, undefined, 180);
  await vi.waitFor(() => expect(executor.running).toBe(0));
  expect(await Effect.runPromise(storage.getSnapshot(run))).toMatchObject({
    status: 'failed',
    error: { code: 'provider_unavailable' },
    completedAt: undefined,
  });
  executor.resume(run.runId);
  await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(executor.running).toBe(0));
  expect(await Effect.runPromise(storage.getSnapshot(run))).toMatchObject({
    status: 'completed',
    error: undefined,
  });
});

it('wakes an accepted Interaction when its concurrent cancellation fails to commit', async () => {
  const storage = createInMemoryTaskStorage();
  const cancelling = await Effect.runPromise(Deferred.make<void>());
  const rejectCancellation = await Effect.runPromise(Deferred.make<void>());
  const update = storage.updateIfStatus!;
  storage.updateIfStatus = (ref, status, patch, expected) =>
    patch.status === 'cancelled'
      ? Deferred.succeed(cancelling, undefined).pipe(
          Effect.zipRight(Deferred.await(rejectCancellation)),
          Effect.zipRight(
            Effect.fail({ reason: 'task_run_store_failed', message: 'Cancellation aborted' }),
          ),
        )
      : update(ref, status, patch, expected);

  const task: TaskDefinition<undefined, string> = {
    id: 'Fixture.approve',
    run: () => Effect.dieMessage('Expected checkpoint execution'),
    execution: {
      initial: () => ({ step: 'finish' }),
      steps: {
        finish: {
          run: ({ response }) =>
            Effect.succeed({ kind: 'complete', result: response?.interactionId ?? 'missing' }),
        },
      },
    },
  };
  const ref = { taskId: task.id, runId: 'approval' };
  await Effect.runPromise(storage.create(ref));
  await Effect.runPromise(
    storage.update(ref, {
      status: 'waiting',
      checkpoint: {
        version: 1,
        state: { step: 'finish' },
        interaction: {
          id: 'approve',
          kind: 'choice',
          prompt: 'Continue?',
          createdAt: new Date().toISOString(),
          options: [{ id: 'yes', label: 'Continue' }],
        },
      },
    }),
  );
  const publish = vi.fn(async () => {});
  const executor = createBrowserCheckpointExecutor({
    task,
    storage,
    publish,
    readInput: () => undefined,
    authorizeInteraction: () => true,
  });
  const cancellation = executor.cancel(ref.runId);
  const rejected = expect(cancellation).rejects.toBeDefined();
  await Effect.runPromise(Deferred.await(cancelling));
  expect(
    await executor.respondToInteraction(
      ref.runId,
      { interactionId: 'approve', optionId: 'yes' },
      {
        actor: { kind: 'system' },
      },
    ),
  ).toBe(true);
  expect(publish).not.toHaveBeenCalled();
  await Effect.runPromise(Deferred.succeed(rejectCancellation, undefined));
  await rejected;
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(executor.running).toBe(0));
  expect(await Effect.runPromise(storage.getSnapshot(ref))).toMatchObject({
    status: 'completed',
    result: 'approve',
  });
});

it.each([
  [{ kind: 'timer', dueAt: 'invalid', state: { step: 'wait' } }, 'task_definition_invalid'],
  [
    {
      kind: 'interaction',
      interaction: { prompt: '', input: { type: 'string' } },
      state: { step: 'wait' },
    },
    'invalid_task_interaction',
  ],
] as const)(
  'persists a terminal diagnostic for an invalid wait transition',
  async (transition, code) => {
    const storage = createInMemoryTaskStorage();
    const task: TaskDefinition<undefined, void> = {
      id: 'Fixture.invalidWait',
      run: () => Effect.dieMessage('Expected checkpoint execution'),
      execution: {
        initial: () => ({ step: 'wait' }),
        steps: { wait: { run: () => Effect.succeed(transition) } },
      },
    };
    const ref = { taskId: task.id, runId: 'invalid' };
    await Effect.runPromise(
      storage.create({ ...ref, checkpoint: { version: 1, state: { step: 'wait' } } }),
    );
    const executor = createBrowserCheckpointExecutor({
      task,
      storage,
      readInput: () => undefined,
      publish: async () => {},
    });
    executor.resume(ref.runId);
    await vi.waitFor(() => expect(executor.running).toBe(0));
    expect(await Effect.runPromise(storage.getSnapshot(ref))).toMatchObject({
      status: 'failed',
      error: { code },
      completedAt: expect.any(String),
    });
  },
);
