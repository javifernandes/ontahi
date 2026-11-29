import type {
  TaskExecutionState,
  TaskRunIdentity,
  TaskRunSource,
  TaskStorage,
} from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';

type LifecycleStorage = Pick<TaskStorage, 'loadSource' | 'update' | 'updateIfStatus'>;

export const isActiveVercelTask = (source: Pick<TaskRunSource, 'status'>) =>
  source.status === 'queued' || source.status === 'running' || source.status === 'waiting';

/** Retry a storage compare-and-set while the caller still owns the transition. */
export const updateVercelTask = (
  storage: LifecycleStorage,
  ref: TaskRunIdentity,
  canUpdate: (source: TaskRunSource) => boolean,
  patch: (source: TaskRunSource) => Partial<TaskRunSource>,
) =>
  Effect.gen(function* () {
    while (true) {
      const source = yield* storage.loadSource(ref);
      if (!canUpdate(source)) return undefined;
      const snapshot = storage.updateIfStatus
        ? yield* storage.updateIfStatus(ref, source.status, patch(source), {
            runtime: source.runtime,
          })
        : yield* storage.update(ref, patch(source));
      if (snapshot) return snapshot;
    }
  });

// A timer can wake in overlapping Workflow executions. Its transition must be
// conditional at the storage boundary, including when a host lacks the capability.
const updateVercelTaskTimer = (...args: Parameters<typeof updateVercelTask>) =>
  args[0].updateIfStatus
    ? updateVercelTask(...args)
    : Effect.fail({
        reason: 'task_timer_unavailable',
        message: 'Vercel Task timers require Task Storage with conditional updates.',
      });

export const parkVercelTaskTimer = (
  storage: LifecycleStorage,
  ref: TaskRunIdentity,
  state: TaskExecutionState,
  dueAtMs: number,
) =>
  updateVercelTaskTimer(storage, ref, isActiveVercelTask, () => ({
    status: 'waiting',
    checkpoint: { version: 1, state, timer: { dueAtMs } },
    updatedAt: new Date().toISOString(),
  }));

export const claimVercelTaskTimer = (
  storage: LifecycleStorage,
  ref: TaskRunIdentity,
  dueAtMs: number,
) =>
  updateVercelTaskTimer(
    storage,
    ref,
    source => source.status === 'waiting' && source.checkpoint?.timer?.dueAtMs === dueAtMs,
    source => ({
      status: 'running',
      checkpoint: { version: 1, state: source.checkpoint!.state },
      updatedAt: new Date().toISOString(),
    }),
  );
