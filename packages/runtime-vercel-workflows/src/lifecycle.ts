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

type TimerStorage = LifecycleStorage & Pick<TaskStorage, 'claimTimer'>;

export type VercelTaskTimer = { id: string; dueAtMs: number };

const timerUnavailable = () =>
  Effect.fail({
    reason: 'task_timer_unavailable',
    message: 'Vercel Task timers require conditional updates and atomic timer claims.',
  });

export const createVercelTaskTimer = (dueAtMs: number): VercelTaskTimer => ({
  id: globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2),
  dueAtMs,
});

export const parkVercelTaskTimer = (
  storage: TimerStorage,
  ref: TaskRunIdentity,
  state: TaskExecutionState,
  timer: VercelTaskTimer,
) =>
  storage.updateIfStatus && storage.claimTimer
    ? updateVercelTask(storage, ref, isActiveVercelTask, () => ({
        status: 'waiting',
        checkpoint: { version: 1, state, timer },
        updatedAt: new Date().toISOString(),
      }))
    : timerUnavailable();

export const claimVercelTaskTimer = (
  storage: TimerStorage,
  ref: TaskRunIdentity,
  timer: VercelTaskTimer,
  state: TaskExecutionState,
) =>
  storage.claimTimer
    ? storage.claimTimer(ref, timer.id, { version: 1, state })
    : timerUnavailable();
