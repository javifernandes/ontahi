import type { AnyEntityDefinition } from '@ontahi/core';
import {
  deferredTaskRuntimeName,
  executeTaskCheckpointStep,
  materializeTaskExecutionInteraction,
  materializeTaskEventWait,
  toTaskFailure,
  taskInteractionAccessDeniedFailure,
  taskTimerDueAtMs,
  traceRuntimeEffect,
  validateTaskInteractionResponse,
  type AnyEventDeclaration,
  type TaskDefinition,
  type TaskFailure,
  type TaskInteractionResponse,
  type TaskInteractionResponseContext,
  type TaskRunIdentity,
  type TaskSnapshot,
  type TaskStorage,
} from '@ontahi/core/runtime/operation-host';
import { cloneJson } from '@ontahi/core/value/json';
import {
  createEntityTaskPersistence,
  runEntityTaskWorker,
  runFencedCheckpoint,
} from '@ontahi/sql/tasks/persistence';
import { Cause, Effect, Option } from 'effect';

import {
  createIndexedDbEntityGraph,
  IndexedDbGraphConflict,
} from '../storage/indexed-db-entity-graph.js';

import { createIndexedDbTaskEvents } from '../storage/indexed-db-task-events.js';

type IndexedDbEntityTaskPersistence = ReturnType<
  typeof createEntityTaskPersistence<ReturnType<typeof createIndexedDbEntityGraph>>
>;

type IndexedDbEntityTaskBinding = Pick<
  IndexedDbEntityTaskPersistence,
  'storage' | 'entity' | 'checkpointPersistence'
> & {
  taskStorage: TaskStorage;
  registerTask(task: TaskDefinition<any, any>): void;
  transaction: ReturnType<typeof createIndexedDbTaskEvents>['transaction'];
  getRetainedEvent: ReturnType<typeof createIndexedDbTaskEvents>['get'];
  retainEvent: ReturnType<typeof createIndexedDbTaskEvents>['retain'];
  getEventConsumption: ReturnType<typeof createIndexedDbTaskEvents>['consumption'];
  respondToInteraction(
    ref: TaskRunIdentity,
    response: TaskInteractionResponse,
    context: TaskInteractionResponseContext,
  ): Effect.Effect<TaskSnapshot | undefined, TaskFailure>;
  runCheckpoint(ref: TaskRunIdentity): Effect.Effect<boolean, TaskFailure>;
  runNextCheckpoint(): Effect.Effect<TaskRunIdentity | undefined, TaskFailure>;
  runWorker(options?: { pollIntervalMs?: number }): Effect.Effect<never, TaskFailure>;
};

/** Experimental Entity-backed checkpoint execution in a dedicated IndexedDB namespace. */
export const createIndexedDbEntityTasks = ({
  tasks,
  entities = [],
  events: eventDeclarations = [],
  leaseMs = 3_000,
  now = Date.now,
  ...database
}: Parameters<typeof createIndexedDbEntityGraph>[0] & {
  readonly events?: readonly AnyEventDeclaration[];
  readonly entities?: readonly AnyEntityDefinition[];
  readonly tasks: readonly TaskDefinition<any, any>[];
  readonly leaseMs?: number;
  readonly now?: () => number;
}): IndexedDbEntityTaskBinding => {
  const storage = createIndexedDbEntityGraph(database);
  const declarations = new Map(eventDeclarations.map(event => [event.id, event]));
  const events = createIndexedDbTaskEvents(storage, declarations, now);
  const binding = createEntityTaskPersistence({
    storage,
    retainedEventDelivery: declarations.size ? events.delivery : undefined,
    leaseMs,
    now,
    isTransientConflict: error => error instanceof IndexedDbGraphConflict,
  });
  binding.storage.bindEntities([...entities, binding.entity, ...events.entities]);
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
        const fail = (code: string, message: string) =>
          write({
            status: 'failed',
            completedAt: new Date(now()).toISOString(),
            checkpoint: undefined,
            error: { code, message },
          });
        const execute = Effect.gen(function* () {
          const started = yield* storage.loadSource(ref);
          if (started.status === 'queued') {
            yield* write({ status: 'running', startedAt: new Date(now()).toISOString() });
          }

          while (true) {
            const source = yield* storage.loadSource(ref);
            if (!source.checkpoint || source.runtime?.name !== deferredTaskRuntimeName)
              return false;

            const step = yield* executeTaskCheckpointStep({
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
            }).pipe(
              Effect.catchAllCause(cause => {
                if (Cause.isInterrupted(cause)) return Effect.failCause(cause);
                const failure = Cause.failureOption(cause);
                const error = toTaskFailure(
                  Option.isSome(failure) ? failure.value : Cause.squash(cause),
                );
                if (error.reason === 'task_worker_lease_lost') return Effect.fail(error);
                return write({
                  status: 'failed',
                  completedAt: new Date(now()).toISOString(),
                  ...(error.reason === 'task_effect_outcome_ambiguous'
                    ? {}
                    : { checkpoint: undefined }),
                  error: { code: error.reason, message: error.message },
                }).pipe(Effect.as(undefined));
              }),
            );
            if (!step) return true;
            const { transition } = step;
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
                yield* fail('task_definition_invalid', 'A Task timer requires a UTC ISO instant.');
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
            if (transition.kind === 'interaction') {
              const interaction = yield* Effect.either(
                materializeTaskExecutionInteraction(ref, transition.interaction, {
                  now: () => new Date(now()).toISOString(),
                }),
              );
              if (interaction._tag === 'Left') {
                yield* fail(interaction.left.reason, interaction.left.message);
              } else {
                yield* write({
                  status: 'waiting',
                  checkpoint: {
                    version: 1,
                    state: cloneJson(transition.state),
                    interaction: interaction.right,
                  },
                });
              }
              return true;
            }
            if (transition.kind === 'event') {
              const pending = yield* Effect.either(
                Effect.try({
                  try: () => materializeTaskEventWait(ref, transition.event, declarations, now()),
                  catch: toTaskFailure,
                }),
              );
              if (pending._tag === 'Left') {
                yield* fail(pending.left.reason, pending.left.message);
              } else {
                yield* write({
                  status: 'waiting',
                  checkpoint: {
                    version: 1,
                    state: cloneJson(transition.state),
                    eventWait: pending.right,
                  },
                });
              }
              return true;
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

  const respondToInteraction: IndexedDbEntityTaskBinding['respondToInteraction'] = (
    ref,
    response,
    { actor },
  ) =>
    Effect.gen(function* () {
      const { status, checkpoint, trigger } = yield* binding.control.loadSource(ref);
      if (trigger.actor?.kind !== actor.kind || trigger.actor.id !== actor.id) {
        return yield* Effect.fail(taskInteractionAccessDeniedFailure(ref));
      }
      if (status !== 'waiting' || !checkpoint?.interaction) return undefined;
      yield* validateTaskInteractionResponse(ref, checkpoint.interaction, response);
      return yield* binding.control.claimInteraction(ref, response.interactionId, {
        version: 1,
        state: checkpoint.state,
        response: cloneJson(response),
      });
    });

  return {
    storage: binding.storage,
    entity: binding.entity,
    taskStorage: binding.control,
    registerTask: task => {
      definitions.set(task.id, task);
    },
    transaction: events.transaction,
    getRetainedEvent: events.get,
    retainEvent: events.retain,
    getEventConsumption: events.consumption,
    respondToInteraction,
    checkpointPersistence: persistence,
    runCheckpoint: ref => driveCheckpoint(ref, false),
    runNextCheckpoint: () => driveNextCheckpoint(false),
    runWorker: options => runEntityTaskWorker(() => driveNextCheckpoint(true), options),
  };
};
