import { type TaskDefinition } from '@ontahi/core/runtime/operation-host';
import { createInMemoryTaskStorage } from '@ontahi/core/runtime/server/tasks';
import { Deferred, Effect } from 'effect';
import { expect, it, vi } from 'vitest';

import { createBrowserCheckpointExecutor } from './checkpoint-executor.js';

const fixture = async (step: Effect.Effect<void>, publish: () => Promise<void>) => {
  const storage = createInMemoryTaskStorage();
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
  });
  executor.resume(run.runId);
  await Effect.runPromise(Deferred.await(started));
  return { executor, storage, run };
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
