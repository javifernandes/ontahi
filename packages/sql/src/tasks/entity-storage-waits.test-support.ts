import { field, graphSchema } from '@ontahi/core';
import {
  createSystemTaskTrigger,
  defineEvent,
  defineTaskExecution,
  defineTaskExecutionStep,
  entity,
  ontahi,
  type AnyEventDeclaration,
  type AnyOntahiEntityDeclaration,
} from '@ontahi/core/runtime/server';
import { taskEventWaitSubscriptionId } from '@ontahi/core/runtime/server/tasks';
import { Cause, Deferred, Effect, Exit } from 'effect';
import { expect } from 'vitest';

import type { createEntityTasks } from './entity-storage.js';

type Binding = ReturnType<typeof createEntityTasks>;
type OpenBinding = (options: { leaseMs: number; now: () => number }) => Binding | Promise<Binding>;

const run = Effect.runPromise;
const actor = { kind: 'system' } as const;

const mount = async (
  open: OpenBinding,
  now: () => number,
  Job: AnyOntahiEntityDeclaration,
  events: readonly AnyEventDeclaration[] = [],
) => {
  const backend = await open({ leaseMs: 10, now });
  const app = ontahi({
    storage: backend.storage,
    entities: [backend.entity, Job],
    tasks: backend.tasks,
    eventRuntime: backend.eventRuntime,
    events,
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
    const loser = await run(
      Effect.promise(() => (winner === 'second' ? thirdAttempt : secondAttempt)).pipe(
        Effect.timeout('5 seconds'),
      ),
    );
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

export async function verifyEntityTaskRetainedEvent(
  open: OpenBinding,
  failAfterAcknowledgement: () => Promise<() => Promise<void>>,
) {
  const Ready = defineEvent({
    id: 'EntityTaskReportReady',
    version: 1,
    description: 'A retained report callback.',
    payload: graphSchema.object({ report: graphSchema.string() }),
  });
  let continuations = 0;
  let seeCommittedConsumption: () => Promise<void> = async () => {
    throw new Error('Missing transaction observer');
  };
  let withTimeout = false;
  type State = { step: 'wait' | 'timeout'; draft: string };
  const Job = entity({
    name: 'EntityTaskRetainedEvent',
    fields: { id: field.id() },
    operations: ({ operation }) => ({
      waitForReport: operation({
        durable: {
          runtime: 'in-process',
          trigger: createSystemTaskTrigger({ actor }),
          execution: defineTaskExecution<object, State, string>({
            initial: () => ({ step: 'wait', draft: 'draft' }),
            steps: {
              wait: defineTaskExecutionStep({
                run: ({ state, event }) =>
                  Effect.promise(async () => {
                    if (event) {
                      const { payload } = event;
                      if (
                        typeof payload !== 'object' ||
                        !payload ||
                        !('report' in payload) ||
                        typeof payload.report !== 'string'
                      )
                        throw new Error('Invalid retained report');
                      await seeCommittedConsumption();
                      continuations += 1;
                      return {
                        kind: 'complete',
                        result: `${state.draft}: ${payload.report}`,
                      };
                    }
                    return {
                      kind: 'event',
                      state: withTimeout ? { ...state, step: 'timeout' } : state,
                      event: {
                        id: 'report-wait',
                        declaration: Ready,
                        correlation: { requestId: withTimeout ? 'report-timeout' : 'report-1' },
                        ...(withTimeout ? { timeoutMs: 100, onTimeout: 'continue' as const } : {}),
                      },
                    };
                  }),
              }),
              timeout: defineTaskExecutionStep({
                run: () => Effect.succeed({ kind: 'complete', result: 'timed out' }),
              }),
            },
          }),
        },
        run: () => Effect.dieMessage('Expected checkpoint execution'),
      }),
    }),
  });

  const first = await mount(open, () => 100, Job, [Ready]);
  const ref = await first.start('EntityTaskRetainedEvent.waitForReport');
  await expect(run(first.runNextCheckpoint())).resolves.toEqual(ref);
  const waiting = await run(first.tasks.storage.loadSource(ref));
  expect(waiting).toMatchObject({
    status: 'waiting',
    checkpoint: { eventWait: { id: 'report-wait' } },
  });
  await expect(run(first.runNextCheckpoint())).resolves.toBeUndefined();

  const runtime = first.eventRuntime;
  if (!runtime?.deliveryInspection)
    throw new Error('Expected a retained Event runtime with inspection.');
  const occurrence = await runtime.accept({
    ...Ready.emit({ report: 'approved' }),
    correlation: { requestId: 'report-1' },
  });
  const subscription = taskEventWaitSubscriptionId(ref, 'report-wait');
  const inspect = () => runtime.deliveryInspection!.inspect(subscription, { limit: 10 });
  seeCommittedConsumption = async () => {
    await expect(run(first.tasks.storage.loadSource(ref))).resolves.toMatchObject({
      status: 'running',
      checkpoint: { eventSettled: true, eventResume: { occurrenceId: occurrence.occurrenceId } },
    });
    await expect(inspect()).resolves.toMatchObject([
      { occurrenceId: occurrence.occurrenceId, state: 'acknowledged', attempt: 1 },
    ]);
  };
  await expect(inspect()).resolves.toMatchObject([
    { occurrenceId: occurrence.occurrenceId, state: 'pending', attempt: 0 },
  ]);

  const second = await mount(open, () => 101, Job, [Ready]);
  const removeFailure = await failAfterAcknowledgement();
  try {
    const failed = await run(Effect.either(second.runNextCheckpoint()));
    expect(failed).toMatchObject({
      _tag: 'Left',
      left: {
        reason: 'task_run_store_failed',
        message: expect.stringContaining('forced event consumption rollback'),
      },
    });
    expect(await run(first.tasks.storage.loadSource(ref))).toEqual(waiting);
    await expect(inspect()).resolves.toMatchObject([
      { occurrenceId: occurrence.occurrenceId, state: 'pending', attempt: 0 },
    ]);
    expect(continuations).toBe(0);
  } finally {
    await removeFailure();
  }

  const third = await mount(open, () => 101, Job, [Ready]);
  const outcomes = await Promise.all([
    run(second.runNextCheckpoint()),
    run(third.runNextCheckpoint()),
  ]);
  expect(outcomes.filter(Boolean)).toEqual([ref]);
  await expect(first.app.getTaskSnapshot(ref)).resolves.toMatchObject({
    status: 'completed',
    result: 'draft: approved',
  });
  await expect(inspect()).resolves.toMatchObject([
    { occurrenceId: occurrence.occurrenceId, state: 'acknowledged', attempt: 1 },
  ]);
  expect(continuations).toBe(1);

  withTimeout = true;
  let now = 200;
  const timerHost = await mount(open, () => now, Job, [Ready]);
  const timed = await timerHost.start('EntityTaskRetainedEvent.waitForReport');
  await expect(run(timerHost.runNextCheckpoint())).resolves.toEqual(timed);
  await expect(run(timerHost.tasks.storage.loadSource(timed))).resolves.toMatchObject({
    status: 'waiting',
    checkpoint: { eventWait: { timeoutAt: new Date(300).toISOString(), onTimeout: 'continue' } },
  });
  now = 299;
  await expect(run(timerHost.runNextCheckpoint())).resolves.toBeUndefined();
  now = 300;
  await expect(run(timerHost.runNextCheckpoint())).resolves.toEqual(timed);
  await expect(timerHost.app.getTaskSnapshot(timed)).resolves.toMatchObject({
    status: 'completed',
    result: 'timed out',
  });
}
