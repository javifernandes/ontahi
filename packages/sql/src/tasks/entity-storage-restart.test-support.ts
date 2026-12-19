import { field, graphSchema } from '@ontahi/core';
import {
  createSystemTaskTrigger,
  defineTaskExecution,
  defineTaskExecutionStep,
  entity,
  ontahi,
} from '@ontahi/core/runtime/server';
import { Deferred, Effect } from 'effect';
import { expect } from 'vitest';

import type { createEntityTasks } from './entity-storage.js';

type Binding = ReturnType<typeof createEntityTasks>;

export async function verifyEntityTaskStorageRestart(
  open: (options: { leaseMs: number; now: () => number }) => Binding | Promise<Binding>,
) {
  const firstEntered = await Effect.runPromise(Deferred.make<void>());
  const secondEntered = await Effect.runPromise(Deferred.make<void>());
  const releaseFirst = await Effect.runPromise(Deferred.make<void>());
  const releaseSecond = await Effect.runPromise(Deferred.make<void>());
  let now = 100;
  let prepares = 0;

  type State = { step: 'prepare' } | { step: 'finish'; draft: string };
  const mount = async (
    owner: string,
    started: Deferred.Deferred<void>,
    release: Deferred.Deferred<void>,
  ) => {
    const backend = await open({ leaseMs: 10, now: () => now });
    const Job = entity({
      name: 'EntityStorageCheckpointJob',
      fields: { id: field.id() },
      operations: ({ operation }) => ({
        prepareReport: operation({
          input: graphSchema.object({ title: graphSchema.string() }),
          durable: {
            runtime: 'in-process',
            trigger: createSystemTaskTrigger({ actor: { kind: 'system' } }),
            execution: defineTaskExecution<{ title: string }, State, string>({
              initial: () => ({ step: 'prepare' }),
              steps: {
                prepare: defineTaskExecutionStep({
                  run: ({ input }) =>
                    Effect.sync(() => {
                      prepares += 1;
                      return {
                        kind: 'continue',
                        state: { step: 'finish', draft: input.title.toUpperCase() },
                      };
                    }),
                }),
                finish: defineTaskExecutionStep({
                  run: ({ state }) =>
                    Effect.gen(function* () {
                      if (state.step !== 'finish') return yield* Effect.dieMessage('Missing draft');
                      yield* Deferred.succeed(started, undefined);
                      yield* Deferred.await(release);
                      return { kind: 'complete', result: `${owner}: ${state.draft}` };
                    }),
                }),
              },
            }),
          },
          run: () => Effect.dieMessage('Expected checkpoint execution'),
        }),
      }),
    });
    const app = ontahi({
      storage: backend.storage,
      entities: [backend.entity, Job],
      tasks: backend.tasks,
    });
    return {
      ...backend,
      start: () =>
        app.invokeOperation(app.graph.entities.EntityStorageCheckpointJob.domain.prepareReport, {
          title: 'Report',
        }),
    };
  };

  const first = await mount('first', firstEntered, releaseFirst);
  const started = await first.start();
  if (!started.ok)
    throw new Error(`Expected Durable Operation to start: ${JSON.stringify(started)}`);
  const value = started.value;
  if (
    typeof value !== 'object' ||
    !value ||
    !('taskId' in value) ||
    typeof value.taskId !== 'string' ||
    !('runId' in value) ||
    typeof value.runId !== 'string'
  )
    throw new Error('Expected a Task run reference.');
  const ref = { taskId: value.taskId, runId: value.runId };
  const original = Effect.runPromise(Effect.either(first.runCheckpoint(ref)));
  let recovered: typeof original | undefined;
  const entered = (gate: Deferred.Deferred<void>, pending: typeof original) =>
    Promise.race([
      Effect.runPromise(Deferred.await(gate).pipe(Effect.timeout('5 seconds'))),
      pending.then(result => {
        throw new Error(`Runner exited before reaching finish: ${JSON.stringify(result)}`);
      }),
    ]);
  try {
    await entered(firstEntered, original);
    // Open the second host only after the first has committed its checkpoint.
    const second = await mount('second', secondEntered, releaseSecond);
    const taskStorage = second.tasks.storage;
    await expect(Effect.runPromise(taskStorage.loadSource(ref))).resolves.toMatchObject({
      checkpoint: { state: { step: 'finish', draft: 'REPORT' } },
    });

    now = 109;
    await expect(Effect.runPromise(second.runCheckpoint(ref))).resolves.toBe(false);
    now = 110;
    recovered = Effect.runPromise(Effect.either(second.runCheckpoint(ref)));
    await entered(secondEntered, recovered);
    expect(prepares).toBe(1);

    now = 111;
    await Effect.runPromise(Deferred.succeed(releaseFirst, undefined));
    expect(await original).toMatchObject({
      _tag: 'Left',
      left: { reason: 'task_worker_lease_lost' },
    });
    await expect(Effect.runPromise(taskStorage.getSnapshot(ref))).resolves.toMatchObject({
      status: 'running',
      result: undefined,
    });

    await Effect.runPromise(Deferred.succeed(releaseSecond, undefined));
    expect(await recovered).toMatchObject({ _tag: 'Right', right: true });
    await expect(Effect.runPromise(taskStorage.getSnapshot(ref))).resolves.toMatchObject({
      status: 'completed',
      result: 'second: REPORT',
    });
    const completed = await Effect.runPromise(taskStorage.loadSource(ref));
    expect(completed.checkpoint).toBeUndefined();
  } finally {
    await Effect.runPromise(Deferred.succeed(releaseFirst, undefined));
    await Effect.runPromise(Deferred.succeed(releaseSecond, undefined));
    await Promise.allSettled([original, recovered]);
  }
}
