import { deserialize, serialize } from 'node:v8';

import { traceRuntimeEffect } from '@ontahi/core/runtime/server';
import type {
  TaskFailure,
  TaskRunIdentity,
  TaskRuntimeRef,
  TaskSnapshot,
} from '@ontahi/core/runtime/server/tasks';
import { Effect, Fiber } from 'effect';
import { getRun, start } from 'workflow/api';
import { getWorld } from 'workflow/runtime';

import type { VercelTaskWorkflow, VercelWorkflowTaskRuntimeOptions } from './contracts.js';
import { isActiveVercelTask } from './lifecycle.js';
import { createVercelWorkflowSubmission, submissionLeaseLost } from './submission.js';

type World = ReturnType<typeof getWorld>;
type Journal = NonNullable<TaskRuntimeRef['submissionJournal']>;
type EventParams = Parameters<World['events']['create']>;
type RunCreated = {
  eventType: 'run_created';
  eventData: {
    deploymentId: string;
    workflowName: string;
    input: unknown;
    executionContext?: Record<string, unknown>;
  };
  correlationId?: string;
  specVersion?: number;
};
type Request = {
  creation: [runId: string | null, data: RunCreated, options?: EventParams[2]];
  dispatch: Parameters<World['queue']>;
};

const matchesIdentity = (request: Partial<Request>, runId: string) =>
  request.creation?.[0] === runId &&
  request.creation[1].eventType === 'run_created' &&
  request.dispatch &&
  'runId' in request.dispatch[1] &&
  request.dispatch[1].runId === runId;

const prepare = async (
  world: World,
  workflow: VercelTaskWorkflow,
  ref: TaskRunIdentity,
): Promise<Journal> => {
  const prepared: Partial<Request> = {};
  const recorded = new Error('Capture Workflow submission before provider I/O.');
  await start(workflow, [ref], {
    world: {
      ...world,
      events: {
        ...world.events,
        async create(
          runId: string | null,
          data: RunCreated | EventParams[1],
          options?: EventParams[2],
        ) {
          if (data.eventType === 'run_created') prepared.creation = [runId, data, options];
          throw recorded;
        },
      },
      async queue(...args: Request['dispatch']) {
        prepared.dispatch = args;
        throw recorded;
      },
    },
  }).catch(error => {
    if (error !== recorded) throw error;
  });
  const runId = prepared.creation?.[0];
  if (!runId || !matchesIdentity(prepared, runId)) {
    throw new Error('Workflow SDK did not produce a matching create and queue request.');
  }
  return { runId, payload: serialize(prepared).toString('base64') };
};

const providerFailure = (error: unknown): TaskFailure => ({
  reason: 'task_effect_outcome_ambiguous',
  message: 'Vercel Workflow submission could not be confirmed.',
  cause: error instanceof Error ? error.message : String(error),
});

export const createVercelSubmissionRecovery = (
  { taskRunStore, resolveWorkflow }: VercelWorkflowTaskRuntimeOptions,
  leaseMs: number,
  cancel: (runId: string) => Effect.Effect<void, TaskFailure>,
) => {
  const storage = taskRunStore;
  const discover = storage.listRunnableSubmissions;
  if (!discover) throw new TypeError('Workflow submission recovery requires Task discovery.');
  const submission = createVercelWorkflowSubmission(storage, leaseMs);

  const recover = (ref: TaskRunIdentity): Effect.Effect<TaskSnapshot | undefined, TaskFailure> =>
    Effect.gen(function* () {
      const initial = yield* storage.loadSource(ref);
      if (initial.runtime?.submissionProtocol !== 'journal-v1') return undefined;
      const owner = yield* submission.claim(ref);
      if (!owner) return undefined;

      const assertOwned = submission
        .renew(owner)
        .pipe(
          Effect.flatMap(snapshot => (snapshot ? Effect.void : Effect.fail(submissionLeaseLost()))),
        );
      const heartbeat = yield* Effect.fork(
        Effect.forever(
          Effect.sleep(Math.max(1, Math.floor(leaseMs / 3))).pipe(Effect.zipRight(assertOwned)),
        ),
      );

      const work = Effect.gen(function* () {
        const source = yield* storage.loadSource(ref);
        const active = isActiveVercelTask(source);
        let journal = source.runtime?.submissionJournal;
        if (!active && !journal) return undefined;
        const world = yield* Effect.try({ try: getWorld, catch: providerFailure });

        if (!journal) {
          const workflow = yield* Effect.try({
            try: () => resolveWorkflow(ref.taskId),
            catch: providerFailure,
          });
          if (!workflow) {
            return yield* Effect.fail({
              reason: 'task_start_failed',
              message: 'No Vercel Workflow is registered for this Task.',
            } satisfies TaskFailure);
          }
          journal = yield* Effect.tryPromise({
            try: () => prepare(world, workflow, { taskId: ref.taskId, runId: ref.runId }),
            catch: providerFailure,
          });
          const recorded = yield* submission.record(owner, journal);
          if (!recorded) return yield* Effect.fail(submissionLeaseLost());
        }

        const { runId, payload } = journal;
        const requests = yield* Effect.try({
          try: () => {
            const request = deserialize(Buffer.from(payload, 'base64')) as Request;
            if (!matchesIdentity(request, runId))
              throw new Error('Workflow submission journal identity mismatch.');
            return request;
          },
          catch: providerFailure,
        });
        const run = getRun(runId);
        const lookup = () =>
          Effect.tryPromise({
            try: async () => ((await run.exists) ? await run.status : undefined),
            catch: providerFailure,
          });
        let status = yield* lookup();
        if (status === undefined) {
          if (!active) return undefined;
          yield* assertOwned;
          const creation = yield* Effect.either(
            Effect.tryPromise({
              try: () => world.events.create(...requests.creation),
              catch: error => error,
            }),
          );
          if (creation._tag === 'Left') {
            if (!(creation.left instanceof Error && creation.left.name === 'EntityConflictError')) {
              return yield* Effect.fail(providerFailure(creation.left));
            }
            status = yield* lookup();
            if (status === undefined) return yield* Effect.fail(providerFailure(creation.left));
          } else {
            status = 'pending';
          }
        }
        if (active && status === 'pending') {
          yield* assertOwned;
          yield* Effect.tryPromise({
            try: () => world.queue(...requests.dispatch),
            catch: providerFailure,
          });
        }
        const linked = yield* submission.attach(owner, runId, status === 'failed');
        if (!linked) return yield* Effect.fail(submissionLeaseLost());
        if (linked.status === 'cancelled') yield* cancel(runId);
        return linked;
      });
      return yield* traceRuntimeEffect('ontahi.runtime.task.submission', work, undefined, {
        attributes: { 'ontahi.task.runtime': 'vercel-workflow' },
        ...(initial.enqueueTrace ? { links: [initial.enqueueTrace] } : {}),
      }).pipe(Effect.ensuring(Fiber.interrupt(heartbeat)));
    });

  const runOnce = (taskIds: readonly string[], limit = 25) =>
    Effect.gen(function* () {
      if (!Number.isSafeInteger(limit) || limit < 1) {
        return yield* Effect.fail({
          reason: 'task_submission_scan_invalid',
          message: 'Workflow submission scan limit must be a positive integer.',
        } satisfies TaskFailure);
      }
      const pending = yield* discover('vercel-workflow', taskIds, limit);
      let attached = 0;
      const failures: { ref: TaskRunIdentity; error: TaskFailure }[] = [];
      for (const ref of pending) {
        const result = yield* Effect.either(recover(ref));
        if (result._tag === 'Left') failures.push({ ref, error: result.left });
        else if (result.right) attached++;
      }
      return { attached, failures };
    });

  return { recover, runOnce };
};
