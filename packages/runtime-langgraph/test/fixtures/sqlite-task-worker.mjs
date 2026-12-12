import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

import { MemorySaver } from '@langchain/langgraph';
import { graphSchema } from '@ontahi/core';
import { defineEvent } from '@ontahi/core/runtime/server';
import { defineTask, defineTaskExecution } from '@ontahi/core/runtime/server/tasks';
import { createSqliteEventRuntime } from '@ontahi/sqlite/events';
import { createSqliteTaskStorage } from '@ontahi/sqlite/tasks';
import { Effect } from 'effect';

import { createLangGraphTaskExecutor } from '../../dist/index.js';

const [filename, role] = process.argv.slice(2);
const database = new DatabaseSync(filename);
database.exec('PRAGMA busy_timeout = 5000');
const storage = createSqliteTaskStorage({ database });
const eventMode = role.startsWith('event-');
const ref = {
  taskId: eventMode ? 'LangGraph.sqlite-event-recovery' : 'LangGraph.sqlite-worker-recovery',
  runId: 'original-run',
};
const ready = defineEvent({
  id: 'SQLiteWorkerReady',
  version: 1,
  description: 'Resumes the parked SQLite Task.',
  payload: graphSchema.object({ ref: graphSchema.string() }),
});
const task = defineTask({
  id: ref.taskId,
  execution: defineTaskExecution({
    initial: () => ({ step: eventMode ? 'awaitEvent' : 'prepare' }),
    steps: {
      awaitEvent: {
        run: ({ state, event }) =>
          Effect.succeed(
            event
              ? { kind: 'complete', result: event.occurrenceId }
              : {
                  kind: 'event',
                  state,
                  event: {
                    id: 'ready',
                    declaration: ready,
                    correlation: { ref: ref.runId, scope: { b: 2, a: 1 } },
                  },
                },
          ),
      },
      prepare: {
        run: () =>
          Effect.succeed({ kind: 'continue', state: { step: 'finish', value: 'persisted' } }),
      },
      finish: {
        run: ({ state }) =>
          role === 'first'
            ? Effect.sync(() => process.send({ kind: 'checkpoint' })).pipe(
                Effect.zipRight(Effect.never),
              )
            : Effect.succeed({ kind: 'complete', result: state.value }),
      },
    },
  }),
  run: () => Effect.dieMessage('Expected checkpointed execution'),
});
const runtime = createLangGraphTaskExecutor({
  checkpointer: new MemorySaver(),
  executionLeaseMs: 1000,
  onBackgroundError: error => console.error(error),
}).createRuntime(
  storage,
  eventMode
    ? {
        events: { runtime: createSqliteEventRuntime({ database }), declarations: [ready] },
      }
    : undefined,
);
runtime.register(task);

if (role === 'first' || role === 'event-first') {
  await Effect.runPromise(runtime.start(task, {}, { runId: ref.runId }));
  if (eventMode) {
    const deadline = Date.now() + 10_000;
    while ((await Effect.runPromise(storage.getSnapshot(ref))).status !== 'waiting') {
      if (Date.now() >= deadline) throw new Error('Timed out parking the Event wait.');
      await delay(25);
    }
    process.send({ kind: 'event-wait' });
  }
  await delay(10_000);
} else {
  // Poll through the executor to discover and resume this known run after the lease expires.
  const deadline = Date.now() + 10_000;
  while (true) {
    if (eventMode) await Effect.runPromise(runtime.runEventsOnce());
    const snapshot = await Effect.runPromise(
      eventMode ? storage.getSnapshot(ref) : runtime.getSnapshot(ref),
    );
    if (['completed', 'failed', 'cancelled'].includes(snapshot.status)) break;
    if (Date.now() >= deadline) throw new Error('Timed out recovering the Task.');
    await delay(25);
  }
}
database.close();
