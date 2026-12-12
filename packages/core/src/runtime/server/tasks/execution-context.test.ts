import { Deferred, Effect, Ref } from 'effect';
import { expect, it } from 'vitest';

import { currentOperationExecutionContext } from '../../operation-execution-context.js';
import { getOperationRuntimeContext } from '../context.js';
import { getRequiredUnitOfWork } from '../unit-of-work.js';

import { defineTask, defineTaskExecution } from './definitions.js';
import { createInProcessTaskRuntime } from './in-process-adapter.js';
import { createInMemoryTaskStorage } from './memory-store.js';

it('scopes context to each concurrent run and rebuilds it on the recovery host', async () => {
  const storage = createInMemoryTaskStorage();
  const barrier = await Effect.runPromise(Deferred.make<void>());
  const arrivals = await Effect.runPromise(Ref.make(0));
  const contexts: {
    before?: string;
    after?: string;
    legacyAtEntry?: string;
    legacyAfter?: string;
    sameUnitOfWork: boolean;
  }[] = [];
  const task = defineTask<undefined, string>({
    id: 'Journal.summarize',
    execution: defineTaskExecution<undefined, { step: string }, string>({
      initial: () => ({ step: 'summarize' }),
      steps: {
        summarize: {
          run: () =>
            Effect.gen(function* () {
              const before = yield* currentOperationExecutionContext;
              const legacyAtEntry = getOperationRuntimeContext()?.scope;
              const unitOfWork = getRequiredUnitOfWork();
              const count = yield* Ref.updateAndGet(arrivals, value => value + 1);
              if (count === 2) yield* Deferred.succeed(barrier, undefined);
              yield* Deferred.await(barrier);
              const after = yield* currentOperationExecutionContext;
              contexts.push({
                before: before?.scope,
                after: after?.scope,
                legacyAtEntry,
                legacyAfter: getOperationRuntimeContext()?.scope,
                sameUnitOfWork: getRequiredUnitOfWork() === unitOfWork,
              });
              return { kind: 'complete', result: after?.scope ?? 'missing' };
            }),
        },
      },
    }),
    run: () => Effect.dieMessage('Expected checkpoint execution'),
  });
  const open = (host: string) => {
    const runtime = createInProcessTaskRuntime({
      storage,
      deferExplicitExecution: true,
      createExecutionContext: source => ({
        scope: `${host}:${source.runId}`,
        telemetrySpanName: source.taskId,
        resources: new Map(),
      }),
    });
    runtime.register?.(task);
    return runtime;
  };
  const original = open('original');
  const fresh = await Effect.runPromise(original.start(task, undefined, { runId: 'fresh' }));
  const interrupted = await Effect.runPromise(
    original.start(task, undefined, { runId: 'interrupted' }),
  );
  await Effect.runPromise(storage.update(interrupted, { status: 'running' }));

  const recovered = open('replacement');
  await Effect.runPromise(
    Effect.all([original.runCheckpoint(fresh), recovered.runCheckpoint(interrupted)], {
      concurrency: 'unbounded',
    }),
  );

  expect(contexts).toHaveLength(2);
  expect(contexts).toEqual(
    expect.arrayContaining(
      ['original:fresh', 'replacement:interrupted'].map(scope => ({
        before: scope,
        after: scope,
        legacyAtEntry: scope,
        legacyAfter: scope,
        sameUnitOfWork: true,
      })),
    ),
  );
  const snapshot = await Effect.runPromise(storage.getSnapshot(fresh));
  expect(snapshot.error).toBeUndefined();
  expect(snapshot).toMatchObject({
    status: 'completed',
    result: 'original:fresh',
  });
  expect(await Effect.runPromise(storage.getSnapshot(interrupted))).toMatchObject({
    status: 'completed',
    result: 'replacement:interrupted',
  });
  expect(await Effect.runPromise(currentOperationExecutionContext)).toBeUndefined();
});
