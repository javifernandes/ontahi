import { Effect } from 'effect';

import type { TaskFailure } from './types.js';

export type TaskEffectLookup<TResult> =
  | { kind: 'found'; result: TResult }
  // The provider contract must exclude a still-pending write for this reference.
  | { kind: 'confirmed-absent' }
  | { kind: 'unknown' };

const ambiguous = (message: string): TaskFailure => ({
  reason: 'task_effect_outcome_ambiguous',
  message,
});

// Both callbacks must use the same reference persisted in the Task checkpoint.
export const reconcileTaskEffect = <TResult>(
  lookup: () => Effect.Effect<TaskEffectLookup<TResult>, TaskFailure>,
  execute: () => Effect.Effect<TResult, TaskFailure>,
): Effect.Effect<TResult, TaskFailure> => {
  const find = () =>
    lookup().pipe(
      Effect.mapError(failure =>
        ambiguous(`External reference lookup failed (${failure.reason}): ${failure.message}`),
      ),
    );
  const reconcile = (whenAbsent: () => Effect.Effect<TResult, TaskFailure>) =>
    Effect.flatMap(find(), match => {
      if (match.kind === 'found') return Effect.succeed(match.result);
      if (match.kind === 'confirmed-absent') return whenAbsent();
      return Effect.fail(ambiguous('External reference lookup was inconclusive.'));
    });

  return reconcile(() =>
    execute().pipe(
      Effect.catchAll(() =>
        reconcile(() =>
          execute().pipe(
            Effect.catchAll(() =>
              reconcile(() =>
                Effect.fail(ambiguous('External retry outcome could not be confirmed.')),
              ),
            ),
          ),
        ),
      ),
    ),
  );
};
