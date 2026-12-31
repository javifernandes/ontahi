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
  type TaskSnapshot,
} from '@ontahi/core/runtime/server';
import type { TaskRuntimeHostOptions } from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';

import { runFencedCheckpoint } from './checkpoint-driver.js';
import type { CheckpointPersistence } from './checkpoint-persistence.js';
import {
  createEntityTaskPersistence,
  entityHostTaskRuntimeName,
  runEntityTaskWorker,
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
  pollEventDeadline?: (
    source: TaskRunSource,
  ) => Effect.Effect<TaskSnapshot | undefined, TaskFailure>;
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
  const renewalIntervalMs = Math.min(2_147_483_647, Math.max(1, Math.floor(leaseMs / 3)));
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
          implicitExecution: {
            runtimeName: entityHostTaskRuntimeName,
            run: (ref, execute) =>
              runFencedCheckpoint({
                persistence: {
                  ...binding.checkpointPersistence,
                  claim: binding.claimHostExecution,
                },
                ref,
                renewalIntervalMs,
                execute: attempt => execute(binding.makeTaskStorage(attempt)).pipe(Effect.as(true)),
              }).pipe(Effect.asVoid),
          },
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
        renewalIntervalMs: renew ? renewalIntervalMs : undefined,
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
    binding.runNextCheckpoint(ref => driveCheckpoint(ref, renew));

  return {
    storage: binding.storage,
    entity: Execution,
    tasks,
    eventRuntime: retainedEvents?.runtime,
    pollEventDeadline: binding.pollEventDeadline,
    checkpointPersistence: binding.checkpointPersistence,
    runCheckpoint: ref => driveCheckpoint(ref, false),
    runNextCheckpoint: () => driveNextCheckpoint(false),
    runWorker: options => runEntityTaskWorker(() => driveNextCheckpoint(true), options),
  };
};
