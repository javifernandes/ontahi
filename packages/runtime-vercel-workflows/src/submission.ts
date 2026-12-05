import { randomUUID } from 'node:crypto';

import type {
  TaskFailure,
  TaskRunIdentity,
  TaskRunSource,
  TaskRuntimeRef,
  TaskStorage,
} from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';

import { isActiveVercelTask } from './lifecycle.js';

type SubmissionStorage = Pick<TaskStorage, 'loadSource' | 'updateIfStatus' | 'readTimerClock'>;

export type VercelWorkflowSubmissionClaim = TaskRunIdentity & {
  readonly token: string;
  readonly acquiredAt: string;
};

export const submissionLeaseLost = (): TaskFailure => ({
  reason: 'task_submission_lease_lost',
  message: 'The dispatcher no longer owns this Workflow submission.',
});

/** Coordinates submission for an admitted Task. The host supplies the recoverable provider request. */
export const createVercelWorkflowSubmission = (storage: SubmissionStorage, leaseMs = 60_000) => {
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) {
    throw new RangeError('Workflow submission lease must be a positive integer in milliseconds.');
  }
  const { updateIfStatus, readTimerClock } = storage;
  if (!updateIfStatus || !readTimerClock) {
    throw new TypeError('Workflow submission leases require guarded writes and a storage clock.');
  }

  const claim = (ref: TaskRunIdentity) =>
    Effect.gen(function* () {
      const token = randomUUID();
      for (let attempt = 0; attempt < 8; attempt++) {
        const source = yield* storage.loadSource(ref);
        const runtime = source.runtime;
        if (
          runtime?.name !== 'vercel-workflow' ||
          runtime.runId ||
          (!isActiveVercelTask(source) && !runtime.submissionJournal) ||
          (source.status !== 'queued' && !runtime.submissionPending)
        )
          return undefined;

        const clock = yield* readTimerClock();
        if (runtime.executionLease && Date.parse(runtime.executionLease.expiresAt) > clock) {
          return undefined;
        }
        const claimed = yield* updateIfStatus(
          ref,
          source.status,
          {
            runtime: {
              ...runtime,
              submissionPending: true,
              executionLease: { token, expiresAt: new Date(clock + leaseMs).toISOString() },
            },
            updatedAt: source.updatedAt,
          },
          { runtime, leaseState: 'available' },
        );
        if (claimed) {
          return {
            taskId: ref.taskId,
            runId: ref.runId,
            token,
            acquiredAt: new Date(clock).toISOString(),
          };
        }
      }
      return undefined;
    });

  const updateOwned = (
    owner: VercelWorkflowSubmissionClaim,
    patch: (source: TaskRunSource, clock: number) => Partial<TaskRunSource> | undefined,
  ) =>
    Effect.gen(function* () {
      for (let attempt = 0; attempt < 8; attempt++) {
        const source = yield* storage.loadSource(owner);
        const runtime = source.runtime;
        if (
          runtime?.name !== 'vercel-workflow' ||
          runtime.runId ||
          runtime.executionLease?.token !== owner.token
        )
          return undefined;

        const clock = yield* readTimerClock();
        if (Date.parse(runtime.executionLease.expiresAt) <= clock) return undefined;
        const changes = patch(source, clock);
        if (!changes) return undefined;
        const snapshot = yield* updateIfStatus(owner, source.status, changes, {
          runtime,
          leaseState: 'live',
        });
        if (snapshot) return snapshot;
      }
      return undefined;
    });

  return {
    claim,
    renew: (owner: VercelWorkflowSubmissionClaim) =>
      updateOwned(owner, (source, clock) => ({
        runtime: {
          ...source.runtime!,
          executionLease: {
            token: owner.token,
            expiresAt: new Date(clock + leaseMs).toISOString(),
          },
        },
        updatedAt: source.updatedAt,
      })),
    record: (
      owner: VercelWorkflowSubmissionClaim,
      journal: NonNullable<TaskRuntimeRef['submissionJournal']>,
    ) =>
      updateOwned(owner, source =>
        source.runtime?.submissionProtocol === 'journal-v1' &&
        !source.runtime.submissionJournal &&
        isActiveVercelTask(source)
          ? {
              runtime: { ...source.runtime, submissionJournal: journal },
              updatedAt: source.updatedAt,
            }
          : undefined,
      ),
    attach: (owner: VercelWorkflowSubmissionClaim, workflowRunId: string, providerFailed = false) =>
      updateOwned(owner, source =>
        !source.runtime?.submissionJournal ||
        source.runtime.submissionJournal.runId === workflowRunId
          ? {
              runtime: { name: 'vercel-workflow', runId: workflowRunId },
              ...(providerFailed && isActiveVercelTask(source)
                ? {
                    status: 'failed' as const,
                    completedAt: new Date().toISOString(),
                    error: {
                      code: 'task_runtime_failed',
                      message: 'Task runtime reported the run failed.',
                    },
                  }
                : {}),
            }
          : undefined,
      ),
  };
};
