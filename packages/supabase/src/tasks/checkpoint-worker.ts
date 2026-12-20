import type {
  TaskDefinition,
  TaskFailure,
  TaskRunIdentity,
  TaskStorage,
} from '@ontahi/core/runtime/server';
import { createInProcessTaskRuntime, projectTaskSnapshot } from '@ontahi/core/runtime/server/tasks';
import { runFencedCheckpoint } from '@ontahi/sql/tasks';
import { Effect } from 'effect';

import { createSupabaseCheckpointPersistence } from './checkpoint-persistence.js';

/** Execute registered, already-admitted checkpoints using only the host's PostgREST RPCs. */
export const createSupabaseCheckpointWorker = ({
  tasks,
  events,
  createExecutionContext,
  renewalIntervalMs = 1_000,
  ...connection
}: Parameters<typeof createSupabaseCheckpointPersistence>[0] & {
  tasks: readonly TaskDefinition<any, any>[];
  events?: Parameters<typeof createInProcessTaskRuntime>[0]['events'];
  createExecutionContext?: Parameters<
    typeof createInProcessTaskRuntime
  >[0]['createExecutionContext'];
  renewalIntervalMs?: number;
}) => {
  if (
    !Number.isSafeInteger(renewalIntervalMs) ||
    renewalIntervalMs <= 0 ||
    renewalIntervalMs > 2_147_483_647
  ) {
    throw new RangeError('Checkpoint renewal interval must be a positive timer delay.');
  }
  const checkpointPersistence = createSupabaseCheckpointPersistence(connection);
  const definitions = new Map(tasks.map(task => [task.id, task]));
  const taskIds = [...definitions.keys()];
  const unsupported = () =>
    Effect.fail({
      reason: 'task_run_store_failed',
      message: 'This operation requires the host Task control plane.',
    } satisfies TaskFailure);

  const runCheckpoint = (ref: TaskRunIdentity) => {
    const task = definitions.get(ref.taskId);
    if (!task?.execution) return Effect.succeed(false);
    return runFencedCheckpoint({
      persistence: checkpointPersistence,
      ref,
      renewalIntervalMs,
      execute: attempt => {
        const loadSource = (identity: TaskRunIdentity) =>
          checkpointPersistence.load(identity, attempt);
        const getSnapshot = (identity: TaskRunIdentity) =>
          loadSource(identity).pipe(Effect.map(projectTaskSnapshot));
        const storage: TaskStorage = {
          loadSource,
          get: getSnapshot,
          getSnapshot,
          update: (identity, patch) =>
            attempt.lock.withPermits(1)(
              checkpointPersistence
                .write(identity, attempt, {
                  ...patch,
                  ...('checkpoint' in patch ? { checkpoint: patch.checkpoint ?? null } : {}),
                })
                .pipe(
                  Effect.tap(source =>
                    Effect.sync(() => {
                      attempt.settled = source.status !== 'running';
                    }),
                  ),
                  Effect.map(projectTaskSnapshot),
                  Effect.uninterruptible,
                ),
            ),
          create: unsupported,
          attachRuntimeRef: unsupported,
          claimInteraction: unsupported,
          claimEvent: unsupported,
          cancelEvent: unsupported,
          listRecent: unsupported,
          listRecentForActor: unsupported,
          listBySubject: unsupported,
        };
        const worker = createInProcessTaskRuntime({
          storage,
          deferExplicitExecution: true,
          supportsDurableTimers: true,
          events,
          createExecutionContext,
        });
        worker.register?.(task);
        return worker.runCheckpoint(ref);
      },
    });
  };

  const runOnce = () =>
    Effect.gen(function* () {
      if (!taskIds.length) return undefined;
      const candidates = yield* checkpointPersistence.listRunnable(taskIds, 32);
      for (const ref of candidates) {
        if (yield* runCheckpoint(ref)) return ref;
      }
      return undefined;
    });

  return {
    checkpointPersistence,
    runCheckpoint,
    runOnce,
    runWorker: ({ pollIntervalMs = 1_000 }: { pollIntervalMs?: number } = {}) => {
      if (
        !Number.isSafeInteger(pollIntervalMs) ||
        pollIntervalMs <= 0 ||
        pollIntervalMs > 2_147_483_647
      ) {
        return Effect.fail({
          reason: 'task_worker_invalid_poll_interval',
          message: 'Checkpoint polling interval must be a positive timer delay.',
        } satisfies TaskFailure);
      }
      return Effect.gen(function* () {
        while (true) {
          const ref = yield* runOnce().pipe(
            Effect.catchAll(error =>
              error.reason === 'task_worker_lease_lost'
                ? Effect.succeed(undefined)
                : Effect.fail(error),
            ),
          );
          if (!ref) yield* Effect.sleep(pollIntervalMs);
        }
      });
    },
  };
};
