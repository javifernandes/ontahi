import { createRemoteDataGraphRuntime } from '@ontahi/core';
import {
  executeTaskCheckpointStep,
  withOperationExecutionContext,
  type TaskDefinition,
  type TaskExecutionCheckpoint,
} from '@ontahi/core/runtime/operation-host';
import {
  createRuntimeProtocolExchange,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import { Effect } from 'effect';

import { gratitudesOn } from '../entities/gratitude.js';
import type { createJournalHost } from './host.js';

type SummaryRun = {
  id: string;
  date: string;
  checkpoint: TaskExecutionCheckpoint;
  status: 'running' | 'completed';
};

const requestResult = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const open = () => {
  const request = indexedDB.open('ontahi.gratitude-journal.tasks', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('runs', { keyPath: 'id' });
  return requestResult(request);
};

const accessRuns = async <T>(
  mode: IDBTransactionMode,
  access: (store: IDBObjectStore) => IDBRequest<T>,
) => {
  const database = await open();
  try {
    const transaction = database.transaction('runs', mode);
    const committed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('Task storage aborted'));
    });
    const [result] = await Promise.all([
      requestResult(access(transaction.objectStore('runs'))),
      committed,
    ]);
    return result;
  } finally {
    database.close();
  }
};

const task: TaskDefinition<undefined, number> = {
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

export const createDurableSummaryHost = (
  application: ReturnType<typeof createJournalHost>,
  onChange: () => void,
) => {
  // The named SharedWorker owns this store. A replacement worker replays unfinished runs.
  const active = new Set<string>();
  const list = (): Promise<SummaryRun[]> => accessRuns('readonly', store => store.getAll());
  const save = (run: SummaryRun) => accessRuns('readwrite', store => store.put(run));

  const resume = (run: SummaryRun, delay = 0) => {
    if (active.has(run.id)) return;
    const work = async () => {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      const { transition } = await Effect.runPromise(
        withOperationExecutionContext(
          executeTaskCheckpointStep({
            task,
            input: undefined,
            checkpoint: run.checkpoint,
            context: {
              taskId: task.id,
              runId: run.id,
              trigger: { cause: 'system', actor: { kind: 'system' } },
              sleep: Effect.sleep,
              progress: () => Effect.dieMessage('Summary step does not emit progress'),
            },
          }),
          { scope: run.id, telemetrySpanName: task.id, resources: new Map() },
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
          input: { id: run.id, date: run.date, entryCount: transition.result },
        },
      })) as { result?: { ok?: boolean } };
      if (!response.result?.ok) throw new Error('Could not publish journal summary');
      await save({ ...run, status: 'completed' });
    };
    active.add(run.id);
    void work()
      .catch(error => {
        // Retain the checkpoint if the outcome is uncertain. Replay uses the same graph ID.
        console.error('No se pudo completar el resumen del diario.', error);
      })
      .finally(() => {
        active.delete(run.id);
        onChange();
      });
    onChange();
  };

  return {
    list,
    get running() {
      return active.size;
    },
    recover: async () => {
      for (const run of await list()) if (run.status === 'running') resume(run);
    },
    start: async (date: string, delay: number) => {
      const applicationHost = await application;
      const transport: RuntimeTransport = { request: applicationHost.dispatch };
      const exchange = createRuntimeProtocolExchange({ transport });
      // Read the same Journal query as the UI and checkpoint its count before starting work.
      const graph = createRemoteDataGraphRuntime({
        transport: body => exchange({ family: 'graph.read', body }),
      });
      const entryCount = await Effect.runPromise(graph.count(gratitudesOn(date), undefined));
      const id = crypto.randomUUID();
      const run: SummaryRun = {
        id,
        date,
        status: 'running',
        checkpoint: { version: 1, state: { step: 'summarize', entryCount } },
      };
      await accessRuns('readwrite', store => store.add(run));
      resume(run, delay);
      return { id };
    },
  };
};
