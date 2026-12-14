import { createRemoteDataGraphRuntime } from '@ontahi/core';
import {
  captureRuntimeTraceContext,
  executeTaskCheckpointStep,
  traceRuntimeEffect,
  withOperationExecutionContext,
  type TaskDefinition,
  type TaskExecutionCheckpoint,
  type TaskRunSource,
  type TaskStorage,
} from '@ontahi/core/runtime/operation-host';
import {
  createRuntimeProtocolExchange,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import { Effect } from 'effect';

import { gratitudesOn } from '../entities/gratitude.js';
import type { createJournalHost } from './host.js';

type LegacySummaryRun = {
  id: string;
  date: string;
  checkpoint: TaskExecutionCheckpoint;
  status: 'running' | 'completed' | 'failed';
  enqueueTrace?: ReturnType<typeof captureRuntimeTraceContext>;
};

const requestResult = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const readLegacyRuns = async (): Promise<LegacySummaryRun[]> => {
  const request = indexedDB.open('ontahi.gratitude-journal.tasks');
  let absent = false;
  request.onupgradeneeded = () => {
    absent = true;
    request.transaction!.abort();
  };
  const database = await requestResult(request).catch(error => {
    if (absent) return undefined;
    throw error;
  });
  if (!database) return [];
  try {
    if (!database.objectStoreNames.contains('runs')) return [];
    return await requestResult(database.transaction('runs').objectStore('runs').getAll());
  } finally {
    database.close();
  }
};

const task: TaskDefinition<{ date: string }, number> = {
  id: 'JournalSummary.generate',
  run: () => Effect.dieMessage('Expected a checkpoint'),
  execution: {
    initial: () => ({ step: 'summarize' }),
    steps: {
      summarize: {
        run: ({ state }) =>
          Effect.succeed({
            kind: 'complete',
            result: (state as { step: string; entryCount: number }).entryCount,
          }),
      },
    },
  },
};

const subjectFor = (date: string) => ({ type: 'JournalDate', id: date });

export const createDurableSummaryHost = (
  application: ReturnType<typeof createJournalHost>,
  storage: TaskStorage,
  onChange: () => void,
) => {
  // The named SharedWorker owns execution. A replacement replays unfinished runs.
  const active = new Set<string>();
  const stopped = new Set<string>();
  const runTask = Effect.runPromise;
  const list = async () =>
    (await runTask(storage.listRecent(Number.MAX_SAFE_INTEGER))).filter(
      run => run.taskId === task.id,
    );
  let recovery: Promise<void> | undefined;

  const importLegacyRuns = async () => {
    for (const run of await readLegacyRuns()) {
      const ref = { taskId: task.id, runId: run.id };
      const imported = await runTask(
        storage
          .create({
            ...ref,
            input: { date: run.date },
            subject: subjectFor(run.date),
            checkpoint: run.checkpoint,
            enqueueTrace: run.enqueueTrace,
          })
          .pipe(
            Effect.as(true),
            Effect.catchAll(error =>
              error.reason === 'task_run_already_exists'
                ? Effect.succeed(false)
                : Effect.fail(error),
            ),
          ),
      );
      if (imported && run.status === 'completed') {
        await runTask(
          storage.update(ref, {
            status: 'completed',
            checkpoint: undefined,
            completedAt: new Date().toISOString(),
          }),
        );
      }
    }
  };

  const resume = (run: TaskRunSource, delay = 0) => {
    if (active.has(run.runId)) return;
    const work = async () => {
      const date = run.subject?.id;
      if (!date || !run.checkpoint) throw new Error('Invalid Journal summary checkpoint');
      await runTask(storage.update(run, { status: 'running' }));
      if (delay) await runTask(Effect.sleep(delay));
      const { transition } = await runTask(
        withOperationExecutionContext(
          executeTaskCheckpointStep({
            task,
            input: { date },
            checkpoint: run.checkpoint,
            context: {
              taskId: task.id,
              runId: run.runId,
              trigger: run.trigger,
              subject: run.subject,
              sleep: Effect.sleep,
              progress: progress => storage.update(run, { progress }),
            },
          }),
          { scope: run.runId, telemetrySpanName: task.id, resources: new Map() },
        ),
      );
      if (transition.kind !== 'complete') throw new Error('Expected a completed summary step');
      const transport: RuntimeTransport = { request: (await application).dispatch };
      const invoke = createRuntimeProtocolExchange({ transport });
      const response = (await invoke({
        family: 'operation',
        body: {
          version: 1,
          kind: 'invoke',
          operationId: 'JournalSummary.publish',
          input: { id: run.runId, date, entryCount: transition.result },
        },
      })) as { result?: { ok?: boolean; message?: string } };
      if (!response.result?.ok)
        throw new Error(response.result?.message ?? 'Could not publish journal summary');
      await runTask(
        storage.update(run, {
          status: 'completed',
          result: transition.result,
          completedAt: new Date().toISOString(),
          checkpoint: undefined,
        }),
      );
    };
    active.add(run.runId);
    const attempt = traceRuntimeEffect(
      'ontahi.runtime.task.attempt',
      Effect.tryPromise({ try: work, catch: error => error }),
      undefined,
      run.enqueueTrace ? { links: [run.enqueueTrace] } : {},
    );
    void runTask(attempt)
      .catch(async error => {
        // Keep the checkpoint. Reopening the runtime retries with the same graph identity.
        stopped.add(run.runId);
        console.error('No se pudo completar el resumen del diario.', error);
        try {
          await runTask(storage.update(run, { status: 'failed' }));
          stopped.delete(run.runId);
        } catch (storageError) {
          console.error('No se pudo guardar el estado del resumen.', storageError);
        }
      })
      .finally(() => {
        active.delete(run.runId);
        onChange();
      });
    onChange();
  };

  return {
    list: async () =>
      (await list()).map(run => ({
        id: run.runId,
        date: run.subject?.id,
        status:
          run.status === 'completed'
            ? ('completed' as const)
            : run.status === 'failed' || stopped.has(run.runId)
              ? ('failed' as const)
              : active.has(run.runId)
                ? ('running' as const)
                : ('waiting' as const),
      })),
    get running() {
      return active.size;
    },
    recover: () =>
      (recovery ??= (async () => {
        await importLegacyRuns();
        for (const run of await list()) {
          if (run.status === 'queued' || run.status === 'running' || run.status === 'failed')
            resume(await runTask(storage.loadSource(run)));
        }
      })().catch(error => {
        recovery = undefined;
        throw error;
      })),
    start: async (date: string, delay: number) => {
      const transport: RuntimeTransport = { request: (await application).dispatch };
      const exchange = createRuntimeProtocolExchange({ transport });
      const graph = createRemoteDataGraphRuntime({
        transport: body => exchange({ family: 'graph.read', body }),
      });
      const entryCount = await runTask(graph.count(gratitudesOn(date), undefined));
      const id = crypto.randomUUID();
      const run = await runTask(
        storage.create({
          taskId: task.id,
          runId: id,
          input: { date },
          subject: subjectFor(date),
          enqueueTrace: captureRuntimeTraceContext(),
          checkpoint: { version: 1, state: { step: 'summarize', entryCount } },
        }),
      );
      resume(run, delay);
      return { id };
    },
  };
};
