import { Effect } from 'effect';

import {
  operationRetryDelayMs,
  type OperationRetryPolicy,
} from '../../../model/operation/execution-policy.js';

import type { TaskFailure } from './types.js';

type RetryCheckpoint = {
  prepared: { retryUntil: number };
  attempt: number;
  policy: OperationRetryPolicy;
};

type RetryAttempt<TCheckpoint, TResult> =
  | { kind: 'success'; result: TResult }
  | { kind: 'retry'; dueAt: string; retry: TCheckpoint };

/** Evaluate one logical attempt. Persist the returned retry together with its timer. */
export const runTaskRetryAttempt = <TCheckpoint extends RetryCheckpoint, TResult>(
  retry: TCheckpoint,
  execute: Effect.Effect<TResult, TaskFailure>,
): Effect.Effect<RetryAttempt<TCheckpoint, TResult>, TaskFailure> =>
  Effect.suspend(() => {
    const { prepared, attempt, policy } = retry;
    if (!Number.isSafeInteger(attempt) || attempt < 1 || attempt > policy.maxAttempts) {
      return Effect.fail({
        reason: 'task_effect_checkpoint_invalid',
        message: 'Checkpoint contains an invalid effect attempt.',
      });
    }
    return execute.pipe(
      Effect.map(result => ({ kind: 'success' as const, result })),
      Effect.catchAll(failure => {
        if (
          failure.reason === 'task_effect_outcome_ambiguous' ||
          failure.reason === 'task_effect_checkpoint_invalid' ||
          !policy.when.includes(failure.reason)
        )
          return Effect.fail(failure);
        if (attempt === policy.maxAttempts) {
          return Effect.fail({
            reason: 'task_effect_retry_exhausted',
            message: `Effect exhausted ${attempt} attempts (${failure.reason}): ${failure.message}`,
          });
        }
        const dueAt = new Date(
          Date.now() + Math.ceil(operationRetryDelayMs(policy.backoff, attempt)),
        );
        if (!Number.isFinite(dueAt.getTime()) || dueAt.getTime() >= prepared.retryUntil) {
          return Effect.fail({
            reason: 'task_effect_retry_window_exhausted',
            message: 'The next retry would fall outside the provider idempotency window.',
          });
        }
        return Effect.succeed({
          kind: 'retry' as const,
          dueAt: dueAt.toISOString(),
          retry: { ...retry, attempt: attempt + 1 },
        });
      }),
    );
  });
