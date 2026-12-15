import {
  executeTaskCheckpointStep,
  materializeTaskExecutionInteraction,
  materializeTaskEventWait,
  type AnyEventDeclaration,
  validateTaskInteractionResponse,
  type TaskInteractionResponse,
  type TaskInteractionResponseContext,
  traceRuntimeEffect,
  withOperationExecutionContext,
  type TaskDefinition,
  type TaskRunIdentity,
  type TaskRunSource,
  type TaskStorage,
} from '@ontahi/core/runtime/operation-host';
import { Effect, Schedule } from 'effect';

type Attempt = {
  controller: AbortController;
  publishing: boolean;
  retry?: boolean;
  runtime?: TaskRunSource['runtime'];
};

const canResume = (run: TaskRunSource) =>
  run.status === 'queued' ||
  run.status === 'running' ||
  (run.status === 'failed' && !run.completedAt) ||
  (run.status === 'waiting' &&
    (run.checkpoint?.timer !== undefined || run.checkpoint?.eventWait !== undefined) &&
    !run.checkpoint.interaction);

const terminalPublicationFailures = new Set([
  'task_effect_outcome_ambiguous',
  'task_effect_retry_exhausted',
  'task_effect_retry_window_exhausted',
  'task_effect_checkpoint_invalid',
  'task_execution_access_denied',
]);

const expiresAt = (runtime: TaskRunSource['runtime']) =>
  Date.parse(runtime?.executionLease?.expiresAt ?? '') || 0;

/** Executes explicit checkpoints under renewable storage leases. */
export const createBrowserCheckpointExecutor = <TInput, TResult>({
  task,
  storage,
  readInput,
  publish,
  authorizeInteraction,
  authorizeRun,
  events,
  onChange,
  onError,
  leaseMs = 3000,
}: {
  task: TaskDefinition<TInput, TResult>;
  storage: TaskStorage;
  readInput(run: TaskRunSource): TInput;
  /** Idempotent by run identity, including replay after an ambiguous publication. */
  publish(run: TaskRunSource, result: TResult): Promise<void>;
  authorizeInteraction?(
    run: TaskRunSource,
    context: TaskInteractionResponseContext,
  ): boolean | Promise<boolean>;
  events?: {
    declarations: readonly AnyEventDeclaration[];
    pollEventWait(ref: TaskRunIdentity): Promise<boolean>;
  };
  /** Revalidate host authority from trusted state before a recovered step or publisher runs. */
  authorizeRun?(run: TaskRunSource): boolean | Promise<boolean>;
  onChange?(): void;
  onError?(error: unknown): void;
  leaseMs?: number;
}) => {
  const updateIfStatus = storage.updateIfStatus?.bind(storage);
  if (!updateIfStatus)
    throw new Error('Browser checkpoint execution requires conditional Task writes.');
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 30 || leaseMs > 2_147_483_647)
    throw new RangeError('Browser Task lease must be between 30 and 2147483647 milliseconds.');

  const eventDeclarations = new Map(events?.declarations.map(event => [event.id, event]));
  const observeSnapshots = storage.observeSnapshots?.bind(storage);
  const active = new Map<string, Attempt>();
  const stopped = new Set<string>();
  const wakeRequested = new Set<string>();
  const cancelling = new Map<string, Promise<boolean>>();
  const runEffect = Effect.runPromise;

  const acquire = async (
    ref: TaskRunIdentity,
    attempt: Attempt,
  ): Promise<TaskRunSource | undefined> => {
    const { signal } = attempt.controller;
    const token = crypto.randomUUID();
    while (!signal.aborted) {
      const run = await runEffect(storage.loadSource(ref));
      if (!canResume(run) || !run.checkpoint || signal.aborted) return undefined;
      if (run.status === 'waiting' && run.checkpoint.eventWait) {
        if (!events) return undefined;
        const claimed = await runEffect(
          Effect.tryPromise(() => events.pollEventWait(ref)).pipe(
            Effect.retry({ times: 2, schedule: Schedule.spaced(100) }),
          ),
          { signal },
        );
        if (!claimed) await runEffect(Effect.sleep(100), { signal });
        continue;
      }
      const timer = run.status === 'waiting' ? run.checkpoint.timer : undefined;
      const remaining = Math.max(expiresAt(run.runtime), timer?.dueAtMs ?? 0) - Date.now();
      if (remaining > 0) {
        await runEffect(Effect.sleep(Math.min(remaining, leaseMs)), { signal });
        continue;
      }
      const runtime = {
        name: 'browser-checkpoint',
        ...(run.runtime?.publicationPending ? { publicationPending: true } : {}),
        executionLease: { token, expiresAt: new Date(Date.now() + leaseMs).toISOString() },
      };
      if (
        await runEffect(
          updateIfStatus(
            ref,
            run.status,
            {
              runtime,
              status: 'running',
              error: undefined,
              ...(timer
                ? { checkpoint: { version: 1 as const, state: run.checkpoint.state } }
                : {}),
            },
            {
              runtime: run.runtime,
              leaseState: 'available',
            },
          ),
        )
      ) {
        attempt.runtime = runtime;
        const claimed = await runEffect(storage.loadSource(ref));
        if (
          claimed.status === 'running' &&
          claimed.checkpoint &&
          claimed.runtime?.executionLease?.token === token &&
          expiresAt(claimed.runtime) > Date.now()
        )
          return claimed;
        attempt.runtime = undefined;
      }
    }
    return undefined;
  };

  const resume = (runId: string, delay = 0, retries = 1) => {
    if (cancelling.has(runId)) {
      wakeRequested.add(runId);
      return;
    }
    if (active.has(runId)) return;
    const ref = { taskId: task.id, runId };
    const attempt: Attempt = { controller: new AbortController(), publishing: false };
    const { signal } = attempt.controller;
    active.set(runId, attempt);
    stopped.delete(runId);
    let parked = false;
    let parking = false;

    // Serialize our renewals and writes so each CAS uses the latest expiry for this token.
    let pending: Promise<unknown> = Promise.resolve();
    const serialize = <T>(work: () => Promise<T>) => {
      const next = pending.then(work);
      pending = next.catch(() => undefined);
      return next;
    };
    const writeOwned = (patch: Partial<TaskRunSource>) =>
      serialize(async () => {
        if (!attempt.runtime || signal.aborted) return undefined;
        const snapshot = await runEffect(
          updateIfStatus(ref, 'running', patch, {
            runtime: attempt.runtime,
            leaseState: 'live',
          }),
        );
        if (!snapshot) {
          attempt.retry = true;
          attempt.controller.abort();
        }
        return snapshot;
      });
    const renew = (publication = false) =>
      serialize(async () => {
        const lease = attempt.runtime?.executionLease;
        if (!lease || signal.aborted || parking) return false;
        const runtime = {
          ...attempt.runtime!,
          ...(publication ? { publicationPending: true } : {}),
          executionLease: { ...lease, expiresAt: new Date(Date.now() + leaseMs).toISOString() },
        };
        const renewed = await runEffect(
          updateIfStatus(
            ref,
            'running',
            { runtime },
            {
              runtime: attempt.runtime,
              leaseState: 'live',
            },
          ),
        );
        if (renewed) attempt.runtime = runtime;
        if (!renewed || expiresAt(runtime) <= Date.now()) {
          attempt.retry = true;
          attempt.controller.abort();
          return false;
        }
        return true;
      });

    const work = async (run: TaskRunSource) => {
      const persisted = run.checkpoint!;
      const heartbeat = setInterval(
        () => {
          void renew().catch(error => {
            attempt.retry = true;
            attempt.controller.abort();
            onError?.(error);
          });
        },
        Math.floor(leaseMs / 3),
      );
      try {
        const checkAuthority = Effect.suspend(() => {
          if (!authorizeRun) return Effect.void;
          return Effect.promise(async () => authorizeRun(run)).pipe(
            Effect.flatMap(allowed =>
              allowed
                ? Effect.void
                : Effect.fail({
                    reason: 'task_execution_access_denied',
                    message: 'Task execution authority was denied.',
                  }),
            ),
          );
        });
        const execute = Effect.gen(function* () {
          const input = readInput(run);
          let checkpoint = persisted;
          if (delay) yield* Effect.sleep(delay);
          while (true) {
            yield* checkAuthority;
            if (signal.aborted || expiresAt(attempt.runtime) <= Date.now()) {
              attempt.retry = true;
              return yield* Effect.interrupt;
            }
            const { transition } = yield* executeTaskCheckpointStep({
              task,
              input,
              checkpoint,
              context: {
                ...ref,
                trigger: run.trigger,
                subject: run.subject,
                sleep: Effect.sleep,
                progress: progress =>
                  Effect.promise(() => writeOwned({ progress })).pipe(
                    Effect.flatMap(snapshot =>
                      snapshot ? Effect.succeed(snapshot) : Effect.interrupt,
                    ),
                  ),
              },
            });
            if (
              transition.kind === 'complete' ||
              transition.kind === 'timer' ||
              transition.kind === 'interaction' ||
              transition.kind === 'event'
            )
              return transition;
            checkpoint = { version: 1, state: transition.state };
            if (!(yield* Effect.promise(() => writeOwned({ checkpoint }))))
              return yield* Effect.interrupt;
          }
        });
        const execution = await runEffect(
          withOperationExecutionContext(Effect.either(execute), {
            scope: runId,
            telemetrySpanName: task.id,
            resources: new Map(),
          }),
          { signal },
        );
        if (execution._tag === 'Left') throw execution.left;
        const transition = execution.right;
        if (
          transition.kind === 'timer' ||
          transition.kind === 'interaction' ||
          transition.kind === 'event'
        ) {
          const checkpoint = { version: 1 as const, state: transition.state };
          const lease = attempt.runtime?.executionLease;
          if (!lease) return;
          const wait = await (async () => {
            switch (transition.kind) {
              case 'interaction': {
                const interaction = await runEffect(
                  Effect.either(materializeTaskExecutionInteraction(ref, transition.interaction)),
                );
                if (interaction._tag === 'Left') throw interaction.left;
                return { interaction: interaction.right };
              }
              case 'event':
                if (!events)
                  throw {
                    reason: 'task_definition_invalid',
                    message: 'Retained Task Events require a browser Event store.',
                  };
                return {
                  eventWait: materializeTaskEventWait(ref, transition.event, eventDeclarations),
                };
              case 'timer': {
                const dueAt = new Date(transition.dueAt);
                if (!Number.isFinite(dueAt.getTime()) || dueAt.toISOString() !== transition.dueAt)
                  throw {
                    reason: 'task_definition_invalid',
                    message: 'A Task timer requires a UTC ISO instant.',
                  };
                return { timer: { dueAtMs: dueAt.getTime() } };
              }
            }
          })();
          parking = true;
          const saved = await writeOwned({
            status: 'waiting',
            checkpoint: { ...checkpoint, ...wait },
            runtime: {
              ...attempt.runtime!,
              executionLease: { ...lease, expiresAt: new Date(0).toISOString() },
            },
          });
          parked = Boolean(saved) && transition.kind !== 'interaction';
          return;
        }
        const result = transition.result;
        while (cancelling.has(runId)) await cancelling.get(runId)?.catch(() => false);
        if (signal.aborted) return;
        attempt.publishing = true;
        if (!(await renew(true)) || signal.aborted) return;
        const authorized = await runEffect(Effect.either(checkAuthority), { signal });
        if (authorized._tag === 'Left') throw authorized.left;
        if (signal.aborted) return;
        if (expiresAt(attempt.runtime) <= Date.now()) {
          attempt.retry = true;
          attempt.controller.abort();
          return;
        }
        await publish(run, result);
        await writeOwned({
          status: 'completed',
          result,
          completedAt: new Date().toISOString(),
          checkpoint: undefined,
        });
      } catch (error) {
        if (signal.aborted) throw error;
        stopped.add(runId);
        try {
          const failure =
            typeof error === 'object' &&
            error !== null &&
            'reason' in error &&
            typeof error.reason === 'string' &&
            'message' in error &&
            typeof error.message === 'string'
              ? { code: error.reason, message: error.message }
              : undefined;
          const terminal =
            failure && (!attempt.publishing || terminalPublicationFailures.has(failure.code));
          if (
            await writeOwned({
              status: 'failed',
              ...(failure ? { error: failure } : {}),
              ...(terminal ? { completedAt: new Date().toISOString() } : {}),
            })
          )
            stopped.delete(runId);
        } catch (storageError) {
          onError?.(storageError);
        }
        throw error;
      } finally {
        clearInterval(heartbeat);
      }
    };

    void acquire(ref, attempt)
      .then(run => {
        if (!run || signal.aborted) return;
        return runEffect(
          traceRuntimeEffect(
            'ontahi.runtime.task.attempt',
            Effect.tryPromise({ try: () => work(run), catch: error => error }),
            undefined,
            run.enqueueTrace ? { links: [run.enqueueTrace] } : {},
          ),
        );
      })
      .catch(error => {
        if (!signal.aborted) onError?.(error);
      })
      .finally(() => {
        active.delete(runId);
        onChange?.();
        const wake = wakeRequested.delete(runId);
        if ((parked || wake) && !signal.aborted) resume(runId);
        else if (attempt.retry && retries > 0) setTimeout(() => resume(runId, 0, retries - 1), 50);
      });
    onChange?.();
  };

  return {
    capabilities: Object.freeze([
      'checkpoints',
      'renewable-leases',
      'durable-timers',
      'cancel-before-publication',
      ...(observeSnapshots ? ['ordered-task-observation'] : []),
      ...(events ? ['retained-events', 'event-deadlines'] : []),
      ...(authorizeInteraction ? ['interaction-responses'] : []),
      ...(authorizeRun ? ['host-authority-revalidation'] : []),
    ]),
    resume: (runId: string, delay?: number) => resume(runId, delay),
    observe: observeSnapshots
      ? (runId: string) => observeSnapshots({ taskId: task.id, runId })
      : undefined,
    isActive: (runId: string) => active.has(runId),
    isStopped: (runId: string) => stopped.has(runId),
    get running() {
      return active.size;
    },
    respondToInteraction: async (
      runId: string,
      response: TaskInteractionResponse,
      context: TaskInteractionResponseContext,
    ): Promise<boolean> => {
      const ref = { taskId: task.id, runId };
      const run = await runEffect(storage.loadSource(ref));
      const checkpoint = run.checkpoint;
      if (run.status !== 'waiting' || !checkpoint?.interaction) return false;
      if (!(await authorizeInteraction?.(run, context))) return false;
      if (
        'decision' in response &&
        response.decision !== 'approve' &&
        response.decision !== 'reject'
      )
        return false;
      await runEffect(validateTaskInteractionResponse(ref, checkpoint.interaction, response));
      const snapshot = await runEffect(
        updateIfStatus(
          ref,
          'waiting',
          {
            status: 'running',
            checkpoint: { version: 1, state: checkpoint.state, response },
          },
          { runtime: run.runtime, leaseState: 'available' },
        ),
      );
      if (!snapshot) return false;
      if (active.has(runId)) wakeRequested.add(runId);
      else resume(runId);
      onChange?.();
      return true;
    },
    cancel: (runId: string): Promise<boolean> => {
      if (cancelling.has(runId) || active.get(runId)?.publishing) return Promise.resolve(false);
      const ref = { taskId: task.id, runId };
      const decide = async () => {
        for (;;) {
          const run = await runEffect(storage.loadSource(ref));
          const pendingInteraction = run.status === 'waiting' && run.checkpoint?.interaction;
          if ((!canResume(run) && !pendingInteraction) || run.runtime?.publicationPending)
            return false;
          const attempt = active.get(runId);
          if (attempt?.publishing) return false;
          if (
            expiresAt(run.runtime) > Date.now() &&
            (!attempt?.runtime ||
              run.runtime?.executionLease?.token !== attempt.runtime.executionLease?.token)
          )
            return false;
          if (
            await runEffect(
              updateIfStatus(
                ref,
                run.status,
                {
                  status: 'cancelled',
                  completedAt: new Date().toISOString(),
                  checkpoint: undefined,
                },
                { runtime: run.runtime },
              ),
            )
          ) {
            attempt?.controller.abort();
            onChange?.();
            return true;
          }
        }
      };
      let cancelled = false;
      const decision = decide()
        .then(result => (cancelled = result))
        .finally(() => {
          cancelling.delete(runId);
          if (wakeRequested.delete(runId) && !cancelled) resume(runId);
        });
      cancelling.set(runId, decision);
      return decision;
    },
  };
};
