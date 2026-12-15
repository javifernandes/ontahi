import {
  executeTaskCheckpointStep,
  traceRuntimeEffect,
  withOperationExecutionContext,
  type TaskDefinition,
  type TaskRunIdentity,
  type TaskRunSource,
  type TaskStorage,
} from '@ontahi/core/runtime/operation-host';
import { Effect } from 'effect';

type Attempt = {
  controller: AbortController;
  publishing: boolean;
  retry?: boolean;
  runtime?: TaskRunSource['runtime'];
};

const canResume = (run: TaskRunSource) =>
  run.status === 'queued' || run.status === 'running' || run.status === 'failed';

const expiresAt = (runtime: TaskRunSource['runtime']) =>
  Date.parse(runtime?.executionLease?.expiresAt ?? '') || 0;

/** Executes explicit checkpoints under renewable storage leases. */
export const createBrowserCheckpointExecutor = <TInput, TResult>({
  task,
  storage,
  readInput,
  publish,
  onChange,
  onError,
  leaseMs = 3000,
}: {
  task: TaskDefinition<TInput, TResult>;
  storage: TaskStorage;
  readInput(run: TaskRunSource): TInput;
  /** Idempotent by run identity, including replay after an ambiguous publication. */
  publish(run: TaskRunSource, result: TResult): Promise<void>;
  onChange?(): void;
  onError?(error: unknown): void;
  leaseMs?: number;
}) => {
  const updateIfStatus = storage.updateIfStatus?.bind(storage);
  if (!updateIfStatus)
    throw new Error('Browser checkpoint execution requires conditional Task writes.');
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 30 || leaseMs > 2_147_483_647)
    throw new RangeError('Browser Task lease must be between 30 and 2147483647 milliseconds.');

  const observeSnapshots = storage.observeSnapshots?.bind(storage);
  const active = new Map<string, Attempt>();
  const stopped = new Set<string>();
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
      const remaining = expiresAt(run.runtime) - Date.now();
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
            { runtime, status: 'running' },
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
    if (active.has(runId) || cancelling.has(runId)) return;
    const ref = { taskId: task.id, runId };
    const attempt: Attempt = { controller: new AbortController(), publishing: false };
    const { signal } = attempt.controller;
    active.set(runId, attempt);
    stopped.delete(runId);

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
        if (!lease || signal.aborted) return false;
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
        const execute = Effect.gen(function* () {
          const input = readInput(run);
          let checkpoint = persisted;
          if (delay) yield* Effect.sleep(delay);
          while (true) {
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
            if (transition.kind === 'complete') return transition.result;
            if (transition.kind !== 'continue')
              return yield* Effect.dieMessage(
                `Unsupported browser Task transition: ${transition.kind}`,
              );
            checkpoint = { version: 1, state: transition.state };
            if (!(yield* Effect.promise(() => writeOwned({ checkpoint }))))
              return yield* Effect.interrupt;
          }
        });
        const result = await runEffect(
          withOperationExecutionContext(execute, {
            scope: runId,
            telemetrySpanName: task.id,
            resources: new Map(),
          }),
          { signal },
        );
        while (cancelling.has(runId)) await cancelling.get(runId)?.catch(() => false);
        if (signal.aborted) return;
        attempt.publishing = true;
        if (!(await renew(true)) || signal.aborted) return;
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
          if (await writeOwned({ status: 'failed' })) stopped.delete(runId);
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
        if (attempt.retry && retries > 0) setTimeout(() => resume(runId, 0, retries - 1), 50);
      });
    onChange?.();
  };

  return {
    resume: (runId: string, delay?: number) => resume(runId, delay),
    observe: observeSnapshots
      ? (runId: string) => observeSnapshots({ taskId: task.id, runId })
      : undefined,
    isActive: (runId: string) => active.has(runId),
    isStopped: (runId: string) => stopped.has(runId),
    get running() {
      return active.size;
    },
    cancel: (runId: string): Promise<boolean> => {
      if (cancelling.has(runId) || active.get(runId)?.publishing) return Promise.resolve(false);
      const ref = { taskId: task.id, runId };
      const decide = async () => {
        for (;;) {
          const run = await runEffect(storage.loadSource(ref));
          if (!canResume(run) || run.runtime?.publicationPending) return false;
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
      const decision = decide().finally(() => cancelling.delete(runId));
      cancelling.set(runId, decision);
      return decision;
    },
  };
};
