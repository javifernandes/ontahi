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
