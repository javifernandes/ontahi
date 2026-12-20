import { query } from '@ontahi/core';
import {
  createInProcessTaskRuntime,
  entity,
  type AnyOntahiEntityDeclaration,
  type EventRuntime,
  type TaskConfig,
  type TaskDefinition,
  type TaskFailure,
  type TaskRunIdentity,
  type TaskRunSource,
  type TaskStorage,
} from '@ontahi/core/runtime/server';
import type { TaskRuntimeHostOptions } from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';

import { runFencedCheckpoint } from './checkpoint-driver.js';
import type { CheckpointPersistence } from './checkpoint-persistence.js';
import {
  createEntityTaskPersistence,
  entityTaskLeaseLost,
  TaskExecutionEntity,
  type EntityTaskGraphStorage,
} from './entity-persistence.js';

const Execution = entity({
  name: TaskExecutionEntity.name,
  fields: TaskExecutionEntity.fields,
  exposure: 'server-only',
});

export const readEntityTaskLease = (
  binding: Pick<EntityTaskBinding<EntityTaskGraphStorage>, 'storage' | 'entity'>,
  ref: TaskRunIdentity,
): Effect.Effect<
  {
    owner: string | null;
    epoch: number;
    leaseUntil: number;
    status: TaskRunSource['status'];
  } | null,
  Error
> =>
  binding.storage.createRuntime().get(
    query(binding.entity as unknown as typeof Execution).where(row =>
      row.id.eq(JSON.stringify([ref.taskId, ref.runId])),
    ),
    undefined,
  );

export type EntityTaskBinding<TStorage extends EntityTaskGraphStorage> = {
  storage: TStorage;
  entity: AnyOntahiEntityDeclaration & { name: 'OntahiTaskExecution' };
  tasks: TaskConfig & { storage: TaskStorage };
  eventRuntime?: EventRuntime;
  /** Experimental persistence boundary used by the checkpoint worker. */
  checkpointPersistence: CheckpointPersistence;
  runCheckpoint: (ref: TaskRunIdentity) => Effect.Effect<boolean, TaskFailure>;
  runNextCheckpoint: () => Effect.Effect<TaskRunIdentity | undefined, TaskFailure>;
  runWorker: (options?: { pollIntervalMs?: number }) => Effect.Effect<never, TaskFailure>;
};

export const createEntityTasks = <TStorage extends EntityTaskGraphStorage>({
  storage,
  leaseMs = 3_000,
  now = Date.now,
  isDuplicateRun = () => false,
  isTransientConflict = () => false,
  retainedEvents,
}: {
  storage: TStorage;
  leaseMs?: number;
  now?: () => number;
  isDuplicateRun?: (error: Error) => boolean;
  isTransientConflict?: (error: Error) => boolean;
  retainedEvents?: Parameters<typeof createEntityTaskPersistence>[0]['retainedEvents'];
}): EntityTaskBinding<TStorage> => {
  const binding = createEntityTaskPersistence({
    storage,
    executionEntity: Execution,
    leaseMs,
    now,
    isDuplicateRun,
    isTransientConflict,
    retainedEvents,
  });
  const definitions = new Map<string, TaskDefinition<any, any>>();
  let createExecutionContext: TaskRuntimeHostOptions['createExecutionContext'];
  let eventHost: TaskRuntimeHostOptions['events'];
  const tasks = {
    storage: binding.control,
    executor: {
      createRuntime: (_, options) => {
        createExecutionContext = options?.createExecutionContext;
        eventHost =
          retainedEvents && options?.events
            ? { runtime: retainedEvents.runtime, declarations: options.events.declarations }
            : undefined;
        binding.setRetainedEventsEnabled(Boolean(eventHost));
        const runtime = createInProcessTaskRuntime({
          storage: binding.control,
          deferExplicitExecution: true,
          createExecutionContext,
        });
        return {
          ...runtime,
          register: task => {
            definitions.set(task.id, task);
            runtime.register?.(task);
          },
        };
      },
    },
  } satisfies TaskConfig;

  const driveCheckpoint = (ref: TaskRunIdentity, renew: boolean) =>
    Effect.suspend(() => {
      const task = definitions.get(ref.taskId);
      if (!task?.execution) return Effect.succeed(false);
      return runFencedCheckpoint({
        persistence: binding.checkpointPersistence,
        ref,
        renewalIntervalMs: renew
          ? Math.min(2_147_483_647, Math.max(1, Math.floor(leaseMs / 3)))
          : undefined,
        execute: attempt => {
          const worker = createInProcessTaskRuntime({
            storage: binding.makeTaskStorage(attempt),
            deferExplicitExecution: true,
            supportsDurableTimers: true,
            readTimerClock: async () => now(),
            events: eventHost,
            createExecutionContext,
          });
          worker.register?.(task);
          return worker.runCheckpoint(ref);
        },
      });
    });

  const driveNextCheckpoint = (renew: boolean) =>
    definitions.size
      ? binding.runNextCheckpoint(ref => driveCheckpoint(ref, renew))
      : Effect.succeed(undefined);

  const runWorker = ({ pollIntervalMs = 1_000 } = {}) =>
    Effect.gen(function* () {
      if (
        !Number.isSafeInteger(pollIntervalMs) ||
        pollIntervalMs <= 0 ||
        pollIntervalMs > 2_147_483_647
      )
        return yield* Effect.fail({
          reason: 'task_worker_invalid_poll_interval',
          message: 'Task worker poll interval must be between 1 and 2147483647 milliseconds.',
        } satisfies TaskFailure);
      while (true) {
        const ref = yield* driveNextCheckpoint(true).pipe(
          Effect.catchAll(error =>
            error.reason === entityTaskLeaseLost.reason
              ? Effect.succeed(undefined)
              : Effect.fail(error),
          ),
        );
        if (!ref) yield* Effect.sleep(pollIntervalMs);
      }
    });

  return {
    storage: binding.storage,
    entity: Execution,
    tasks,
    eventRuntime: retainedEvents?.runtime,
    checkpointPersistence: binding.checkpointPersistence,
    runCheckpoint: ref => driveCheckpoint(ref, false),
    runNextCheckpoint: () => driveNextCheckpoint(false),
    runWorker,
  };
};
