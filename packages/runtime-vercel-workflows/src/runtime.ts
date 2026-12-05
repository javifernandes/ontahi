import 'server-only';

import {
  createOperationFailure,
  getServerRuntimeConfig,
  type TaskFailure,
  type TaskRuntime,
  validateTaskInput,
} from '@ontahi/core/runtime/server';
import {
  taskInteractionAccessDeniedFailure,
  taskInteractionMismatchFailure,
  taskInteractionNotPendingFailure,
  validateTaskInteractionResponse,
} from '@ontahi/core/runtime/server/tasks';
import { cloneJson } from '@ontahi/core/value/json';
import { Effect, Fiber, Stream } from 'effect';
import { getRun, resumeHook, start } from 'workflow/api';

import type { VercelTaskWorkflowInput, VercelWorkflowTaskRuntimeOptions } from './contracts.js';
import { vercelInteractionHookToken } from './interactions.js';
import { isActiveVercelTask, updateVercelTask } from './lifecycle.js';
import { mapVercelWorkflowStatus, reconcileTaskSnapshot } from './reconciliation.js';
import { createVercelSubmissionRecovery } from './submission-recovery.js';
import {
  createVercelWorkflowSubmission,
  submissionLeaseLost,
  type VercelWorkflowSubmissionClaim,
} from './submission.js';

export {
  createVercelWorkflowSubmission,
  type VercelWorkflowSubmissionClaim,
} from './submission.js';

const now = () => new Date().toISOString();

const toTaskFailure = (reason: string, message: string, error?: unknown): TaskFailure =>
  createOperationFailure(reason, message, {
    cause: error instanceof Error ? error.message : error == null ? undefined : String(error),
  });

const cancelWorkflow = (runId: string) =>
  Effect.tryPromise({
    try: async () => {
      const run = getRun(runId);
      if (isActiveVercelTask({ status: mapVercelWorkflowStatus(await run.status) })) {
        await run.cancel();
      }
    },
    catch: error =>
      toTaskFailure(
        'task_provider_cancellation_failed',
        'Vercel Workflow cancellation could not be confirmed.',
        error,
      ),
  });

const defaultCreateRunId = () =>
  globalThis.crypto?.randomUUID?.() ??
  `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;

export const createVercelWorkflowTaskRuntime = (options: VercelWorkflowTaskRuntimeOptions) =>
  createRuntime(
    options,
    options.submissionRecovery || options.submissionLeaseMs === undefined
      ? undefined
      : createVercelWorkflowSubmission(options.taskRunStore, options.submissionLeaseMs),
    options.submissionRecovery
      ? createVercelSubmissionRecovery(options, options.submissionLeaseMs ?? 60_000, cancelWorkflow)
      : undefined,
  );

const createRuntime = (
  {
    taskRunStore,
    resolveWorkflow,
    createRunId = defaultCreateRunId,
    submissionLeaseMs,
  }: VercelWorkflowTaskRuntimeOptions,
  submission: ReturnType<typeof createVercelWorkflowSubmission> | undefined,
  recovery: ReturnType<typeof createVercelSubmissionRecovery> | undefined,
): TaskRuntime & {
  runSubmissionsOnce?: ReturnType<typeof createVercelSubmissionRecovery>['runOnce'];
} => ({
  ...(recovery && { runSubmissionsOnce: recovery.runOnce }),
  supportsAtomicAdmission: taskRunStore.admit !== undefined,
  ...(taskRunStore.observeSnapshots && {
    observe: (ref: VercelTaskWorkflowInput) =>
      taskRunStore.observeSnapshots!(ref).pipe(
        Stream.drainFork(
          Stream.repeatEffect(
            Effect.flatMap(taskRunStore.loadSource(ref), source =>
              reconcileTaskSnapshot(source, taskRunStore, { terminalOnly: true }),
            ).pipe(Effect.delay('1 second')),
          ).pipe(Stream.takeUntil(snapshot => !isActiveVercelTask(snapshot))),
        ),
      ),
  }),
  ...(taskRunStore.updateIfStatus && {
    cancel: (ref: VercelTaskWorkflowInput) =>
      Effect.gen(function* () {
        const snapshot = yield* updateVercelTask(
          taskRunStore,
          ref,
          source =>
            source.runtime?.name === 'vercel-workflow' &&
            isActiveVercelTask(source) &&
            !source.checkpoint?.eventWait,
          source => ({
            status: 'cancelled',
            completedAt: now(),
            ...(source.status !== 'queued' ||
            source.runtime?.runId ||
            source.runtime?.submissionPending
              ? {
                  error: {
                    code: 'task_effect_outcome_ambiguous',
                    message: 'Workflow cancelled before confirming its external effects.',
                  },
                }
              : {}),
          }),
        );
        const source = yield* taskRunStore.loadSource(ref);
        if (source.status === 'waiting' && source.checkpoint?.eventWait) {
          return yield* Effect.fail(
            toTaskFailure(
              'task_event_wait_cancel_required',
              'Use Event-wait cancellation while this Task is waiting for an Event.',
            ),
          );
        }
        if (
          source.status === 'cancelled' &&
          source.runtime?.name === 'vercel-workflow' &&
          source.runtime.runId
        ) {
          yield* cancelWorkflow(source.runtime.runId);
        }
        return snapshot;
      }),
  }),
  start: (task, input, options) =>
    Effect.gen(function* () {
      const parsedInput = yield* validateTaskInput(task, input);
      const runId = options?.runId ?? createRunId();
      const createInput = {
        taskId: task.id,
        runId,
        input: parsedInput,
        trigger: options?.trigger,
        subject: options?.subject,
        ...(recovery
          ? { enqueueTrace: getServerRuntimeConfig().telemetry.captureTraceContext?.() }
          : {}),
        ...(taskRunStore.updateIfStatus || taskRunStore.observeSnapshots
          ? {
              runtime: {
                name: 'vercel-workflow',
                ...(recovery ? { submissionProtocol: 'journal-v1' as const } : {}),
              },
            }
          : {}),
      };
      const admission = options?.admission;
      if (admission && !taskRunStore.admit) {
        return yield* Effect.fail(
          toTaskFailure(
            'task_admission_unavailable',
            'Task storage does not support atomic admission.',
          ),
        );
      }
      const stored = admission
        ? yield* taskRunStore.admit!(createInput, admission)
        : { created: true, source: yield* taskRunStore.create(createInput) };
      const { source } = stored;
      if (!stored.created) {
        return {
          taskId: source.taskId,
          runId: source.runId,
          status: source.status,
          ...(source.subject ? { subject: source.subject } : {}),
          admission:
            source.error?.code === 'task_effect_outcome_ambiguous'
              ? ('reconciliation-required' as const)
              : source.status === 'completed'
                ? ('already-completed' as const)
                : ('reused' as const),
        };
      }
      if (recovery) {
        const linked = yield* recovery.recover(source);
        return {
          taskId: source.taskId,
          runId: source.runId,
          status: linked?.status ?? (yield* taskRunStore.loadSource(source)).status,
          ...(source.subject ? { subject: source.subject } : {}),
          ...(admission ? { admission: 'created' as const } : {}),
        };
      }
      const guarded = taskRunStore.updateIfStatus !== undefined;
      let owner: VercelWorkflowSubmissionClaim | undefined;
      const workflowRun = yield* Effect.gen(function* () {
        const workflow = yield* Effect.try({
          try: () => {
            const workflow = resolveWorkflow(task.id);
            if (!workflow) throw new Error(`Task "${task.id}" does not have a Vercel workflow.`);
            return workflow;
          },
          catch: error => toTaskFailure('task_start_failed', 'Failed to start task.', error),
        });
        if (submission) {
          owner = yield* submission.claim(source);
          if (!owner) return undefined;
        } else if (guarded) {
          const submitting = yield* updateVercelTask(
            taskRunStore,
            source,
            candidate => candidate.status === 'queued',
            () => ({ runtime: { name: 'vercel-workflow', submissionPending: true } }),
          );
          if (!submitting) return undefined;
        }
        const send = Effect.tryPromise({
          try: () => start(workflow, [{ taskId: task.id, runId }]),
          catch: error =>
            admission || submission
              ? toTaskFailure(
                  'task_effect_outcome_ambiguous',
                  'Vercel Workflow start could not be confirmed.',
                  error,
                )
              : toTaskFailure('task_start_failed', 'Failed to start task.', error),
        });
        if (!submission || !owner) return yield* send;
        const claim = owner;
        const renew = Effect.sleep(Math.max(1, Math.floor(submissionLeaseMs! / 3))).pipe(
          Effect.zipRight(submission.renew(claim)),
        );
        const heartbeat = yield* Effect.fork(
          Effect.forever(
            renew.pipe(
              Effect.flatMap(snapshot =>
                snapshot ? Effect.void : Effect.fail(submissionLeaseLost()),
              ),
            ),
          ),
        );
        return yield* send.pipe(Effect.ensuring(Fiber.interrupt(heartbeat)));
      }).pipe(
        Effect.tapError(error => {
          // A lost provider response leaves the claimed submission recoverable after expiry.
          if (submission && owner) return Effect.succeed(undefined);
          const patch = {
            status: 'failed' as const,
            completedAt: now(),
            error: { code: error.reason, message: error.message },
          };
          return guarded
            ? updateVercelTask(
                taskRunStore,
                source,
                candidate => candidate.status === 'queued' && !candidate.runtime?.executionLease,
                () => patch,
              )
            : taskRunStore.update(source, patch);
        }),
      );
      const started = {
        taskId: task.id,
        runId,
        ...(admission ? { admission: 'created' as const } : {}),
        ...(source.subject ? { subject: source.subject } : {}),
      };
      if (!workflowRun) {
        return { ...started, status: (yield* taskRunStore.loadSource(source)).status };
      }
      const runtime = { name: 'vercel-workflow', runId: workflowRun.runId };
      const snapshot =
        submission && owner
          ? yield* submission.attach(owner, workflowRun.runId)
          : taskRunStore.updateIfStatus
            ? yield* updateVercelTask(
                taskRunStore,
                source,
                candidate =>
                  !candidate.runtime?.executionLease &&
                  (!candidate.runtime?.runId || candidate.runtime.runId === workflowRun.runId),
                () => ({ runtime }),
              )
            : yield* taskRunStore.attachRuntimeRef(source, runtime);
      if (!snapshot) return yield* Effect.fail(submissionLeaseLost());
      if (snapshot.status === 'cancelled') yield* cancelWorkflow(workflowRun.runId);
      const status =
        snapshot.status === 'queued'
          ? mapVercelWorkflowStatus(yield* Effect.promise(() => workflowRun.status))
          : snapshot.status;

      if (snapshot.status === 'queued' && status !== 'queued') {
        const updated = guarded
          ? yield* updateVercelTask(
              taskRunStore,
              source,
              candidate => candidate.status === 'queued',
              () => ({ status }),
            )
          : yield* taskRunStore.update(source, { status });
        return {
          ...started,
          status: (updated ?? (yield* taskRunStore.loadSource(source))).status,
        };
      }

      return {
        ...started,
        status:
          guarded && snapshot.status === 'queued'
            ? (yield* taskRunStore.loadSource(source)).status
            : status,
      };
    }).pipe(
      Effect.mapError(error =>
        'reason' in error && 'message' in error
          ? error
          : toTaskFailure('task_start_failed', 'Failed to start task.', error),
      ),
    ),
  getSnapshot: ref =>
    Effect.gen(function* () {
      const source = yield* taskRunStore.loadSource(ref);
      return yield* reconcileTaskSnapshot(source, taskRunStore);
    }),
  listRecent: limit => taskRunStore.listRecent(limit),
  cancelEventWait: ref =>
    Effect.gen(function* () {
      const source = yield* taskRunStore.loadSource(ref);
      const wait = source.checkpoint?.eventWait;
      if (!wait || source.status !== 'waiting') {
        return yield* Effect.fail({
          reason: 'task_event_wait_not_pending',
          message: 'Task run has no pending Event wait.',
          ...ref,
        } satisfies TaskFailure);
      }
      const snapshot = yield* taskRunStore.cancelEvent(ref, wait.id, 'cancelled');
      if (!snapshot) {
        return yield* Effect.fail({
          reason: 'task_event_wait_not_pending',
          message: 'Task run has no pending Event wait.',
          ...ref,
        } satisfies TaskFailure);
      }
      return snapshot;
    }),
  respondToInteraction: (ref, response, context) =>
    Effect.gen(function* () {
      const source = yield* taskRunStore.loadSource(ref);
      if (
        source.trigger.actor?.kind !== context.actor.kind ||
        source.trigger.actor.id !== context.actor.id
      ) {
        return yield* Effect.fail(taskInteractionAccessDeniedFailure(ref));
      }
      const checkpoint = source.checkpoint;
      if (checkpoint?.response?.interactionId === response.interactionId) {
        return yield* taskRunStore.getSnapshot(ref);
      }
      if (!checkpoint?.interaction) {
        return yield* Effect.fail(taskInteractionNotPendingFailure(ref));
      }
      if (checkpoint.interaction.id !== response.interactionId) {
        return yield* Effect.fail(taskInteractionMismatchFailure(ref, response.interactionId));
      }
      yield* validateTaskInteractionResponse(ref, checkpoint.interaction, response);
      const nextCheckpoint = {
        version: 1 as const,
        state: checkpoint.state,
        response: cloneJson(response),
      };
      const snapshot = yield* taskRunStore.claimInteraction(
        ref,
        response.interactionId,
        nextCheckpoint,
      );
      if (!snapshot) return yield* Effect.fail(taskInteractionNotPendingFailure(ref));
      yield* Effect.tryPromise({
        try: () =>
          resumeHook(vercelInteractionHookToken(ref, response.interactionId), cloneJson(response)),
        catch: error =>
          toTaskFailure(
            'task_interaction_resume_failed',
            'Failed to resume task interaction.',
            error,
          ),
      }).pipe(
        Effect.tapError(error => {
          const completedAt = now();
          const patch = {
            status: 'failed' as const,
            completedAt,
            updatedAt: completedAt,
            error: { code: error.reason, message: error.message },
          };
          return (
            taskRunStore.updateIfStatus
              ? updateVercelTask(taskRunStore, ref, isActiveVercelTask, () => patch)
              : taskRunStore.update(ref, patch)
          ).pipe(Effect.catchAll(() => Effect.void));
        }),
      );
      return snapshot;
    }),
});
