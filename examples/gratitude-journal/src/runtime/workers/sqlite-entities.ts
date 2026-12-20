/// <reference lib="webworker" />

import { query } from '@ontahi/core';
import {
  createRuntimeProtocolDispatcher,
  type RuntimeActivitySnapshot,
} from '@ontahi/core/runtime/protocol';
import { createBrowserEntityTaskWorker, serveDedicatedWorker } from '@ontahi/runtime-browser';
import { createSqliteEntityTaskPersistence } from '@ontahi/sqlite/tasks/persistence';
import { Effect, Stream } from 'effect';

import { JournalSummary, publishJournalSummary } from '../../entities/summary.js';
import { createSqliteJournalGraph, openOpfsJournalDatabase } from '../../storage/sqlite.js';
import { sqliteEntitySummaryChannel } from '../activity.js';
import { createEntityJournalApplication } from '../entity-journal.js';

serveDedicatedWorker(self as unknown as DedicatedWorkerGlobalScope, async () => {
  const database = await openOpfsJournalDatabase('.ontahi-gratitude-journal-entities');
  const graphRuntime = createSqliteJournalGraph(database, { summaries: true });
  const binding = createSqliteEntityTaskPersistence({ database });
  const worker = createBrowserEntityTaskWorker({ binding });
  const host = await createEntityJournalApplication(
    { graphRuntime, durableTasks: worker },
    8_000,
    input => graphRuntime.transaction(graph => publishJournalSummary(graph, input)),
  );

  const channel = new BroadcastChannel(sqliteEntitySummaryChannel);
  void Effect.runPromise(
    host
      .observe(query(JournalSummary), undefined)
      .pipe(Stream.runForEach(() => Effect.sync(() => channel.postMessage(null)))),
  ).catch(error => console.error('No se pudieron observar los resúmenes.', error));
  void Effect.runPromise(worker.runWorker({ pollIntervalMs: 100 })).catch(error =>
    console.error('No se pudo ejecutar el worker de resúmenes.', error),
  );

  const runtimeId = crypto.randomUUID();
  const inspect = createRuntimeProtocolDispatcher({
    handlers: {
      'runtime.activity': async () =>
        ({
          kind: 'activity-snapshot',
          runtimeId,
          executions: (await Effect.runPromise(worker.taskStorage.listRecent(32))).flatMap(run => {
            if (run.status === 'queued' || run.status === 'cancelled') return [];
            return [
              {
                id: run.runId,
                operationId: run.taskId,
                status: run.status,
                ...(run.status === 'completed' && typeof run.result === 'number'
                  ? { response: { ok: true, value: run.result } }
                  : {}),
              },
            ];
          }),
        }) satisfies RuntimeActivitySnapshot,
    },
  });
  return request =>
    request.family === 'runtime.activity' ? inspect(request, undefined) : host.dispatch(request);
});
