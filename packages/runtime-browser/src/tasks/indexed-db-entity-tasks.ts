import type { AnyEntityDefinition } from '@ontahi/core';
import {
  deferredTaskRuntimeName,
  executeTaskCheckpointStep,
  taskTimerDueAtMs,
  traceRuntimeEffect,
  type TaskDefinition,
  type TaskFailure,
  type TaskRunIdentity,
  type TaskStorage,
} from '@ontahi/core/runtime/operation-host';
import { cloneJson } from '@ontahi/core/value/json';
import {
  createEntityTaskPersistence,
  runEntityTaskWorker,
  runFencedCheckpoint,
} from '@ontahi/sql/tasks/persistence';
import { Effect } from 'effect';

import {
  createIndexedDbEntityGraph,
  IndexedDbGraphConflict,
} from '../storage/indexed-db-entity-graph.js';

type IndexedDbEntityTaskPersistence = ReturnType<
  typeof createEntityTaskPersistence<ReturnType<typeof createIndexedDbEntityGraph>>
>;

type IndexedDbEntityTaskBinding = Pick<
  IndexedDbEntityTaskPersistence,
  'storage' | 'entity' | 'checkpointPersistence'
> & {
  taskStorage: TaskStorage;
  runCheckpoint(ref: TaskRunIdentity): Effect.Effect<boolean, TaskFailure>;
  runNextCheckpoint(): Effect.Effect<TaskRunIdentity | undefined, TaskFailure>;
  runWorker(options?: { pollIntervalMs?: number }): Effect.Effect<never, TaskFailure>;
};

/** Experimental Entity-backed checkpoint execution in a dedicated IndexedDB namespace. */
export const createIndexedDbEntityTasks = ({
  tasks,
  entities = [],
  leaseMs = 3_000,
  now = Date.now,
  ...database
}: Parameters<typeof createIndexedDbEntityGraph>[0] & {
  readonly entities?: readonly AnyEntityDefinition[];
  readonly tasks: readonly TaskDefinition<any, any>[];
  readonly leaseMs?: number;
  readonly now?: () => number;
}): IndexedDbEntityTaskBinding => {
  const binding = createEntityTaskPersistence({
    storage: createIndexedDbEntityGraph(database),
    leaseMs,
    now,
    isTransientConflict: error => error instanceof IndexedDbGraphConflict,
  });
  binding.storage.bindEntities([...entities, binding.entity]);
  const definitions = new Map(tasks.map(task => [task.id, task]));
  const persistence = binding.checkpointPersistence;

  const driveCheckpoint = (ref: TaskRunIdentity, renew: boolean) => {
    const task = definitions.get(ref.taskId);
    if (!task?.execution) return Effect.succeed(false);
    return runFencedCheckpoint({
      persistence,
      ref,
      renewalIntervalMs: renew
        ? Math.min(2_147_483_647, Math.max(1, Math.floor(leaseMs / 3)))
        : undefined,
      execute: attempt => {
        const storage = binding.makeTaskStorage(attempt);
        const write = (changes: Parameters<typeof storage.update>[1]) =>
          storage.update(ref, changes);
        const execute = Effect.gen(function* () {
          const started = yield* storage.loadSource(ref);
          if (started.status === 'queued') {
            yield* write({ status: 'running', startedAt: new Date(now()).toISOString() });
          }

          while (true) {
            const source = yield* storage.loadSource(ref);
            if (!source.checkpoint || source.runtime?.name !== deferredTaskRuntimeName)
              return false;

            const { transition } = yield* executeTaskCheckpointStep({
              task,
              input: source.input,
              checkpoint: source.checkpoint,
              context: {
                ...ref,
                trigger: source.trigger,
                subject: source.subject,
                progress: progress => write({ progress }),
                sleep: Effect.sleep,
              },
            });
            if (transition.kind === 'complete') {
              yield* write({
                status: 'completed',
                completedAt: new Date(now()).toISOString(),
                result: transition.result,
                checkpoint: undefined,
              });
              return true;
            }
            if (transition.kind === 'timer') {
              const dueAtMs = taskTimerDueAtMs(transition.dueAt);
              if (dueAtMs === undefined) {
                yield* write({
                  status: 'failed',
                  completedAt: new Date(now()).toISOString(),
                  checkpoint: undefined,
                  error: {
                    code: 'task_definition_invalid',
                    message: 'A Task timer requires a UTC ISO instant.',
                  },
                });
              } else {
                yield* write({
                  status: 'waiting',
                  checkpoint: {
                    version: 1,
                    state: cloneJson(transition.state),
                    timer: { dueAtMs },
                  },
                });
              }
              return true;
            }
            if (transition.kind !== 'continue') {
              return yield* Effect.fail({
                reason: 'task_wait_unavailable',
                message:
                  'This IndexedDB Entity worker supports durable Timers. Event and Interaction waits are unavailable.',
              } satisfies TaskFailure);
            }
            yield* write({ checkpoint: { version: 1, state: cloneJson(transition.state) } });
          }
        });
        return traceRuntimeEffect('ontahi.runtime.task.attempt', execute);
      },
    });
  };

  const driveNextCheckpoint = (renew: boolean) =>
    definitions.size
      ? binding.runNextCheckpoint(ref => driveCheckpoint(ref, renew))
      : Effect.succeed(undefined);

  return {
    storage: binding.storage,
    entity: binding.entity,
    taskStorage: binding.control,
    checkpointPersistence: persistence,
    runCheckpoint: ref => driveCheckpoint(ref, false),
    runNextCheckpoint: () => driveNextCheckpoint(false),
    runWorker: options => runEntityTaskWorker(() => driveNextCheckpoint(true), options),
  };
};
