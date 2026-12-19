import { field, graphSchema } from '@ontahi/core';
import {
  createSystemTaskTrigger,
  defineTaskExecution,
  defineTaskExecutionStep,
  entity,
  ontahi,
} from '@ontahi/core/runtime/server';
import { deferredTaskRuntimeName } from '@ontahi/core/runtime/server/tasks';
import { Cause, Deferred, Effect, Exit } from 'effect';
import { expect } from 'vitest';

import { readEntityTaskLease, type createEntityTasks } from './entity-storage.js';

type Binding = ReturnType<typeof createEntityTasks>;

export async function verifyEntityTaskStorageRestart(
  open: (options: { leaseMs: number; now: () => number }) => Binding | Promise<Binding>,
  scenario: 'fencing' | 'renewal' = 'fencing',
) {
  const firstEntered = await Effect.runPromise(Deferred.make<void>());
  const secondEntered = await Effect.runPromise(Deferred.make<void>());
  const releaseFirst = await Effect.runPromise(Deferred.make<void>());
  const releaseSecond = await Effect.runPromise(Deferred.make<void>());
  const leaseMs = scenario === 'renewal' ? 90 : 10;
  let now = 100;
  let prepares = 0;

  type State = { step: 'prepare' } | { step: 'finish'; draft: string };
  const mount = async (
    owner: string,
    started: Deferred.Deferred<void>,
    release: Deferred.Deferred<void>,
  ) => {
    const backend = await open({ leaseMs, now: () => now });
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
  for (let index = 0; scenario === 'fencing' && index < 33; index += 1) {
    await Effect.runPromise(
      first.tasks.storage.create({
        taskId: 'EntityStorage.unregistered',
        runId: `older-${index}`,
        runtime: { name: deferredTaskRuntimeName },
        checkpoint: { version: 1, state: { step: 'finish' } },
      }),
    );
  }
  now = 101;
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
  const entered = (gate: Deferred.Deferred<void>, pending: Promise<unknown>) =>
    Promise.race([
      Effect.runPromise(Deferred.await(gate).pipe(Effect.timeout('5 seconds'))),
      pending.then(result => {
        throw new Error(`Runner exited before reaching finish: ${JSON.stringify(result)}`);
      }),
    ]);
  if (scenario === 'renewal') {
    const abortFirst = new AbortController();
    const abortSecond = new AbortController();
    const original = Effect.runPromiseExit(first.runWorker({ pollIntervalMs: 5 }), {
      signal: abortFirst.signal,
    });
    let recovered: Promise<unknown> | undefined;
    try {
      await entered(firstEntered, original);
      const second = await mount('second', secondEntered, releaseSecond);
      const execution = () => Effect.runPromise(readEntityTaskLease(second, ref));
      const snapshot = () => Effect.runPromise(second.tasks.storage.getSnapshot(ref));

      recovered = Effect.runPromiseExit(second.runWorker({ pollIntervalMs: 5 }), {
        signal: abortSecond.signal,
      });
      now = 161;
      await expect.poll(async () => (await execution())?.leaseUntil).toBe(251);
      now = 221;
      await expect.poll(async () => (await execution())?.leaseUntil).toBe(311);
      expect(await execution()).toMatchObject({ epoch: 1, status: 'running' });
      expect(await Effect.runPromise(Deferred.isDone(secondEntered))).toBe(false);
      await expect(Effect.runPromise(second.runNextCheckpoint())).resolves.toBeUndefined();
      expect(await snapshot()).toMatchObject({ status: 'running', result: undefined });

      // Simulate a stopped worker. Its heartbeat ends without releasing the persisted lease.
      abortFirst.abort();
      const stopped = await original;
      expect(Exit.isFailure(stopped) && Cause.isInterruptedOnly(stopped.cause)).toBe(true);
      now = 310;
      await expect(Effect.runPromise(second.runNextCheckpoint())).resolves.toBeUndefined();
      expect(await execution()).toMatchObject({ epoch: 1, leaseUntil: 311 });

      now = 311;
      await entered(secondEntered, recovered);
      expect(prepares).toBe(1);
      expect(await execution()).toMatchObject({ epoch: 2, status: 'running' });
      await Effect.runPromise(Deferred.succeed(releaseSecond, undefined));
      await expect.poll(async () => (await snapshot()).status).toBe('completed');
      expect(await snapshot()).toMatchObject({ result: 'second: REPORT' });
      expect(await execution()).toMatchObject({ owner: null, leaseUntil: 0, epoch: 2 });
    } finally {
      abortFirst.abort();
      abortSecond.abort();
      await Promise.allSettled([original, recovered]);
    }
    return;
  }

  const original = Effect.runPromise(Effect.either(first.runCheckpoint(ref)));
  let recovered: Promise<unknown> | undefined;
  try {
    await entered(firstEntered, original);
    // Open the second host only after the first has committed its checkpoint.
    const second = await mount('second', secondEntered, releaseSecond);
    const taskStorage = second.tasks.storage;
    await expect(Effect.runPromise(taskStorage.loadSource(ref))).resolves.toMatchObject({
      checkpoint: { state: { step: 'finish', draft: 'REPORT' } },
    });

    now = 110;
    await expect(Effect.runPromise(second.runNextCheckpoint())).resolves.toBeUndefined();
    now = 111;
    recovered = Effect.runPromise(Effect.either(second.runNextCheckpoint()));
    await entered(secondEntered, recovered);
    expect(prepares).toBe(1);

    now = 112;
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
    expect(await recovered).toMatchObject({ _tag: 'Right', right: ref });
    await expect(Effect.runPromise(taskStorage.getSnapshot(ref))).resolves.toMatchObject({
      status: 'completed',
      result: 'second: REPORT',
    });
    const completed = await Effect.runPromise(taskStorage.loadSource(ref));
    expect(completed.checkpoint).toBeUndefined();
    await expect(Effect.runPromise(second.runNextCheckpoint())).resolves.toBeUndefined();
  } finally {
    await Effect.runPromise(Deferred.succeed(releaseFirst, undefined));
    await Effect.runPromise(Deferred.succeed(releaseSecond, undefined));
    await Promise.allSettled([original, recovered]);
  }
}
