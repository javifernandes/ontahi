import { field } from '@ontahi/core';
import {
  createSystemTaskTrigger,
  defineTaskExecution,
  defineTaskExecutionStep,
  entity,
  ontahi,
  type AnyOntahiEntityDeclaration,
} from '@ontahi/core/runtime/server';
import { Cause, Deferred, Effect, Exit } from 'effect';
import { expect } from 'vitest';

import type { createEntityTasks } from './entity-storage.js';

type Binding = ReturnType<typeof createEntityTasks>;
type OpenBinding = (options: { leaseMs: number; now: () => number }) => Binding | Promise<Binding>;

const run = Effect.runPromise;
const actor = { kind: 'system' } as const;

const mount = async (open: OpenBinding, now: () => number, Job: AnyOntahiEntityDeclaration) => {
  const backend = await open({ leaseMs: 10, now });
  const app = ontahi({
    storage: backend.storage,
    entities: [backend.entity, Job],
    tasks: backend.tasks,
  });
  const start = async (operationId: string) => {
    const operation = app.resolveOperation(operationId);
    if (!operation) throw new Error(`Missing fixture Operation ${operationId}`);
    const result = await app.invokeOperation(operation, {});
    if (!result.ok) throw new Error(`Task start failed: ${JSON.stringify(result)}`);
    const value = result.value;
    if (
      typeof value !== 'object' ||
      value === null ||
      !('taskId' in value) ||
      typeof value.taskId !== 'string' ||
      !('runId' in value) ||
      typeof value.runId !== 'string'
    )
      throw new Error('Expected a Task run reference.');
    return { taskId: value.taskId, runId: value.runId };
  };
  return { ...backend, app, start };
};

export async function verifyEntityTaskInteraction(open: OpenBinding) {
  let continuations = 0;
  const Job = entity({
    name: 'EntityTaskApproval',
    fields: { id: field.id() },
    operations: ({ operation }) => ({
      review: operation({
        durable: {
          runtime: 'in-process',
          trigger: createSystemTaskTrigger({ actor }),
          execution: defineTaskExecution<object, { step: 'review' }, string>({
            initial: () => ({ step: 'review' }),
            steps: {
              review: defineTaskExecutionStep({
                run: ({ state, response }) =>
                  Effect.sync(() => {
                    if (response && 'decision' in response) {
                      continuations += 1;
                      return { kind: 'complete', result: response.decision };
                    }
                    return {
                      kind: 'interaction',
                      state,
                      interaction: {
                        id: 'review-approval',
                        prompt: 'Approve?',
                        proposal: { id: 'review', summary: 'Continue the fixture', requests: [{}] },
                      },
                    };
                  }),
              }),
            },
          }),
        },
        run: () => Effect.dieMessage('Expected checkpoint execution'),
      }),
    }),
  });

  const first = await mount(open, () => 100, Job);
  const ref = await first.start('EntityTaskApproval.review');
  await expect(run(first.runNextCheckpoint())).resolves.toEqual(ref);
  await expect(first.app.getTaskSnapshot(ref)).resolves.toMatchObject({
    status: 'waiting',
    interaction: { id: 'review-approval', kind: 'approval' },
  });

  const second = await mount(open, () => 101, Job);
  const third = await mount(open, () => 101, Job);
  await expect(run(second.runNextCheckpoint())).resolves.toBeUndefined();

  const responses = [
    second.app.respondToTaskInteraction(
      ref,
      { interactionId: 'review-approval', decision: 'approve' },
      { actor },
    ),
    third.app.respondToTaskInteraction(
      ref,
      { interactionId: 'review-approval', decision: 'reject' },
      { actor },
    ),
  ];
  const replies = await Promise.allSettled(responses);
  expect(replies.some(reply => reply.status === 'fulfilled')).toBe(true);
  const saved = await run(third.tasks.storage.loadSource(ref));
  expect(saved.status).toBe('running');
  const decision = saved.checkpoint?.response;
  expect(decision).toMatchObject({ interactionId: 'review-approval' });
  expect(saved.checkpoint?.interaction).toBeUndefined();
  expect(continuations).toBe(0);

  // The other response can be acknowledged as a replay. It cannot replace the stored decision.
  if (
    !decision ||
    !('decision' in decision) ||
    (decision.decision !== 'approve' && decision.decision !== 'reject')
  )
    throw new Error('Missing persisted approval');
  await third.app.respondToTaskInteraction(
    ref,
    {
      interactionId: 'review-approval',
      decision: decision.decision === 'approve' ? 'reject' : 'approve',
    },
    { actor },
  );
  expect((await run(third.tasks.storage.loadSource(ref))).checkpoint?.response).toEqual(decision);

  const resumed = await Promise.all([
    run(second.runNextCheckpoint()),
    run(third.runNextCheckpoint()),
  ]);
  expect(resumed.filter(Boolean)).toEqual([ref]);
  expect(continuations).toBe(1);
  await expect(first.app.getTaskSnapshot(ref)).resolves.toMatchObject({
    status: 'completed',
    result: decision.decision,
  });
}

export async function verifyEntityTaskTimer(open: OpenBinding) {
  let now = 100;
  const due = 150;
  let waits = 0;
  let continuations = 0;
  const entered = await run(Deferred.make<string>());
  const release = await run(Deferred.make<void>());
  type State = { step: 'park' } | { step: 'finish'; draft: string };
  const makeJob = (host: string, hold = false) =>
    entity({
      name: 'EntityTaskTimer',
      fields: { id: field.id() },
      operations: ({ operation }) => ({
        schedule: operation({
          durable: {
            runtime: 'in-process',
            trigger: createSystemTaskTrigger({ actor }),
            execution: defineTaskExecution<object, State, string>({
              initial: () => ({ step: 'park' }),
              steps: {
                park: defineTaskExecutionStep({
                  run: () =>
                    Effect.sync(() => {
                      waits += 1;
                      return {
                        kind: 'timer',
                        state: { step: 'finish', draft: 'scheduled report' },
                        dueAt: new Date(due).toISOString(),
                      };
                    }),
                }),
                finish: defineTaskExecutionStep({
                  run: ({ state }) =>
                    Effect.gen(function* () {
                      if (state.step !== 'finish')
                        return yield* Effect.dieMessage('Missing timer draft');
                      continuations += 1;
                      if (hold) {
                        yield* Deferred.succeed(entered, host);
                        yield* Deferred.await(release);
                      }
                      return { kind: 'complete', result: `${host}: ${state.draft}` };
                    }),
                }),
              },
            }),
          },
          run: () => Effect.dieMessage('Expected checkpoint execution'),
        }),
      }),
    });

  const clock = () => now;
  const first = await mount(open, clock, makeJob('first'));
  const ref = await first.start('EntityTaskTimer.schedule');
  await expect(run(first.runNextCheckpoint())).resolves.toEqual(ref);
  await expect(first.app.getTaskSnapshot(ref)).resolves.toMatchObject({
    status: 'waiting',
    waitingOn: { kind: 'timer', dueAt: new Date(due).toISOString() },
  });

  const second = await mount(open, clock, makeJob('second', true));
  const third = await mount(open, clock, makeJob('third', true));
  now = due - 1;
  await expect(run(second.runNextCheckpoint())).resolves.toBeUndefined();
  const abortSecond = new AbortController();
  const abortThird = new AbortController();
  now = due;
  const attempt = (worker: typeof second, signal: AbortSignal) =>
    Effect.runPromiseExit(worker.runNextCheckpoint(), { signal });
  const secondAttempt = attempt(second, abortSecond.signal);
  const thirdAttempt = attempt(third, abortThird.signal);
  try {
    const winner = await Promise.race([
      run(Deferred.await(entered).pipe(Effect.timeout('5 seconds'))),
      Promise.all([secondAttempt, thirdAttempt]).then(() => {
        throw new Error('Both contenders exited without entering the timer continuation.');
      }),
    ]);
    const loser = await (winner === 'second' ? thirdAttempt : secondAttempt);
    expect(Exit.isSuccess(loser) && loser.value === undefined).toBe(true);
    expect(continuations).toBe(1);
    const consumed = await run(first.tasks.storage.loadSource(ref));
    expect(consumed.status).toBe('running');
    expect(consumed.checkpoint).toMatchObject({
      timerResume: true,
      state: { step: 'finish', draft: 'scheduled report' },
    });
    expect(consumed.checkpoint?.timer).toBeUndefined();

    // A worker can stop after consuming the timer and before confirming the continuation.
    (winner === 'second' ? abortSecond : abortThird).abort();
    const interrupted = await (winner === 'second' ? secondAttempt : thirdAttempt);
    expect(Exit.isFailure(interrupted) && Cause.isInterruptedOnly(interrupted.cause)).toBe(true);

    const recovery = await mount(open, clock, makeJob('recovery'));
    now = due + 9;
    await expect(run(recovery.runNextCheckpoint())).resolves.toBeUndefined();
    now = due + 10;
    await expect(run(recovery.runNextCheckpoint())).resolves.toEqual(ref);
    expect(waits).toBe(1);
    expect(continuations).toBe(2);
    await expect(recovery.app.getTaskSnapshot(ref)).resolves.toMatchObject({
      status: 'completed',
      result: 'recovery: scheduled report',
    });
  } finally {
    abortSecond.abort();
    abortThird.abort();
    await run(Deferred.succeed(release, undefined));
    await Promise.allSettled([secondAttempt, thirdAttempt]);
  }
}
