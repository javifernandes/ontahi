import type { TaskFailure, TaskRunIdentity } from '@ontahi/core/runtime/server';
import { Effect } from 'effect';

import type { CheckpointLease, CheckpointPersistence } from './checkpoint-persistence.js';

export type CheckpointAttempt = CheckpointLease & {
  settled: boolean;
  lock: Effect.Semaphore;
};

/** Drive one claimed checkpoint and wait for in-flight writes on interruption. */
export const runFencedCheckpoint = ({
  persistence,
  ref,
  renewalIntervalMs,
  execute,
}: {
  persistence: CheckpointPersistence;
  ref: TaskRunIdentity;
  renewalIntervalMs?: number;
  execute: (attempt: CheckpointAttempt) => Effect.Effect<boolean, TaskFailure>;
}) =>
  Effect.gen(function* () {
    const claim = yield* persistence.claim(ref);
    if (!claim) return false;
    if (!claim.lease) return true;
    const attempt: CheckpointAttempt = {
      ...claim.lease,
      settled: false,
      lock: yield* Effect.makeSemaphore(1),
    };
    const execution = execute(attempt);
    const keepLease = (interval: number) =>
      Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep(interval);
          const active = yield* attempt.lock.withPermits(1)(
            Effect.suspend(() =>
              attempt.settled
                ? Effect.succeed(false)
                : persistence.renew(ref, attempt).pipe(Effect.as(true)),
            ),
          );
          if (!active) return yield* Effect.never;
        }
      });
    return yield* (
      renewalIntervalMs === undefined
        ? execution
        : Effect.raceFirst(execution, keepLease(renewalIntervalMs))
    ).pipe(Effect.ensuring(attempt.lock.withPermits(1)(Effect.void)));
  });
