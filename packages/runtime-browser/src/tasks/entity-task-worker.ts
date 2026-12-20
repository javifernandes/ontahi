import {
  deferredTaskRuntimeName,
  executeTaskCheckpointStep,
  materializeTaskExecutionInteraction,
  materializeTaskEventWait,
  toTaskFailure,
  taskTimerDueAtMs,
  traceRuntimeEffect,
  type AnyEventDeclaration,
  type TaskDefinition,
  type TaskFailure,
  type TaskRunIdentity,
  type TaskStorage,
} from '@ontahi/core/runtime/operation-host';
import { cloneJson } from '@ontahi/core/value/json';
import {
  type createEntityTaskPersistence,
  runEntityTaskWorker,
  runFencedCheckpoint,
} from '@ontahi/sql/tasks/persistence';
import { Cause, Effect, Option } from 'effect';

type BrowserEntityTaskPersistence = ReturnType<typeof createEntityTaskPersistence>;

export const createBrowserEntityTaskWorker = ({
  binding,
  tasks = [],
  declarations = new Map(),
  leaseMs = 3_000,
  now = Date.now,
}: {
  binding: Pick<
    BrowserEntityTaskPersistence,
    'control' | 'checkpointPersistence' | 'makeTaskStorage' | 'runNextCheckpoint'
  >;
  tasks?: readonly TaskDefinition<any, any>[];
  declarations?: ReadonlyMap<string, AnyEventDeclaration>;
  leaseMs?: number;
  now?: () => number;
}): {
  taskStorage: TaskStorage;
  registerTask(task: TaskDefinition<any, any>): void;
  runCheckpoint(ref: TaskRunIdentity): Effect.Effect<boolean, TaskFailure>;
  runNextCheckpoint(): Effect.Effect<TaskRunIdentity | undefined, TaskFailure>;
  runWorker(options?: { pollIntervalMs?: number }): Effect.Effect<never, TaskFailure>;
} => {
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

  return {
    taskStorage: binding.control,
    registerTask: task => {
      definitions.set(task.id, task);
    },
    runCheckpoint: ref => driveCheckpoint(ref, false),
    runNextCheckpoint: () => driveNextCheckpoint(false),
    runWorker: options => runEntityTaskWorker(() => driveNextCheckpoint(true), options),
  };
};
