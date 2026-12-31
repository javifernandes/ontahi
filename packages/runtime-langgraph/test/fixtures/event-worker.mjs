import { setTimeout as delay } from 'node:timers/promises';

import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { graphSchema } from '@ontahi/core';
import { defineEvent, ontahi } from '@ontahi/core/runtime/server';
import {
  defineIdempotentTaskEffect,
  defineTask,
  defineTaskExecution,
} from '@ontahi/core/runtime/server/tasks';
import { createPostgresEventRuntime } from '@ontahi/postgres/events';
import {
  createPostgresEntityTasks,
  createPostgresTaskEventDeadlinePoller,
  createPostgresTaskStorage,
} from '@ontahi/postgres/tasks';
import { Effect } from 'effect';
import { Pool } from 'pg';

import { createLangGraphTaskExecutor } from '../../dist/index.js';

const pool = new Pool({ connectionString: process.env.ONTAHI_POSTGRES_TEST_URL });
const {
  mode,
  timer,
  eventDeadline,
  retry,
  sqlitePath,
  tables,
  ref,
  entityBinding,
  claimBarrier,
  timerContinue,
  interruptAfterContinue,
} = JSON.parse(process.argv[2]);
const saver = SqliteSaver.fromConnString(sqlitePath);

const ready = defineEvent({
  id: 'LangGraphIntegrationReady',
  version: 1,
  description: 'Callback for the LangGraph restart integration test.',
  payload: graphSchema.object({ ref: graphSchema.string() }),
});
const entityTasks = entityBinding
  ? await createPostgresEntityTasks({ pool, retainedEvents: true })
  : undefined;
const baseStorage =
  entityTasks?.tasks.storage ?? createPostgresTaskStorage({ pool, tables: tables.tasks });
const events =
  entityTasks?.eventRuntime ?? createPostgresEventRuntime({ pool, tables: tables.events });
if (entityTasks) {
  ontahi({
    storage: entityTasks.storage,
    entities: [entityTasks.entity],
    tasks: entityTasks.tasks,
    eventRuntime: events,
    events: [ready],
  });
}
let claimBarrierUsed = false;
const pauseBeforeClaim = () =>
  Effect.promise(async () => {
    if (claimBarrierUsed) return;
    claimBarrierUsed = true;
    await new Promise(resolve => {
      process.once('message', resolve);
      process.send({ atClaim: true });
    });
  });
const storage = claimBarrier
  ? {
      ...baseStorage,
      claimTimer: (...args) =>
        pauseBeforeClaim().pipe(Effect.zipRight(baseStorage.claimTimer(...args))),
      updateIfStatus: (...args) => {
        const [, status, changes] = args;
        const update = baseStorage.updateIfStatus(...args);
        return eventDeadline && status === 'waiting' && changes.runtime?.executionLease
          ? pauseBeforeClaim().pipe(Effect.zipRight(update))
          : update;
      },
    }
  : baseStorage;

const unavailable = { reason: 'provider_unavailable', message: 'Rejected before writing.' };
const idempotentEffect = attempt =>
  defineIdempotentTaskEffect({
    id: 'retry-create-customer',
    retryWindowMs: 60_000,
    isDefinitiveFailure: failure => failure.reason === unavailable.reason,
    execute: (_input, providerKey) =>
      Effect.promise(() =>
        pool.query(`INSERT INTO "${tables.audit}" (run_id, occurrence_id) VALUES ($1, $2)`, [
          ref.runId,
          providerKey,
        ]),
      ).pipe(
        Effect.zipRight(
          attempt === 2 && retry === 'success'
            ? Effect.succeed('customer-1')
            : Effect.fail(unavailable),
        ),
      ),
  });

const task = defineTask({
  id: ref.taskId,
  execution: defineTaskExecution({
    initial: () => ({ step: 'wait' }),
    steps: {
      retry: {
        run: ({ state }) =>
          idempotentEffect(state.retry.attempt)
            .runAttempt(state.retry)
            .pipe(
              Effect.map(attempt =>
                attempt.kind === 'success'
                  ? { kind: 'complete', result: attempt.result }
                  : {
                      kind: 'timer',
                      dueAt: attempt.dueAt,
                      state: { ...state, retry: attempt.retry },
                    },
              ),
            ),
      },
      finish: {
        run: ({ state }) =>
          Effect.promise(async () => {
            if (interruptAfterContinue) {
              process.send({ continued: true });
              await new Promise(resolve => process.once('disconnect', resolve));
            }
            await pool.query(
              `INSERT INTO "${tables.audit}" (run_id, occurrence_id) VALUES ($1, $2)`,
              [ref.runId, state.marker],
            );
            return { kind: 'complete', result: state.marker };
          }),
      },
      resume: {
        run: ({ state, event }) =>
          timerContinue
            ? Effect.succeed({ kind: 'continue', state: { ...state, step: 'finish' } })
            : Effect.promise(async () => {
                const result = await pool.query(
                  `INSERT INTO "${tables.audit}" (run_id, occurrence_id)
             SELECT $1, $2 WHERE $3::timestamptz IS NULL OR clock_timestamp() >= $3`,
                  [ref.runId, event?.occurrenceId ?? state.marker, state.dueAt ?? null],
                );
                if (result.rowCount !== 1)
                  throw new Error('Timer continuation ran before its deadline');
                return { kind: 'complete', result: event?.occurrenceId ?? state.marker };
              }),
      },
      wait: {
        run: ({ state, event }) => {
          if (retry) {
            return Effect.succeed({
              kind: 'continue',
              state: {
                step: 'retry',
                retry: idempotentEffect(1).prepareRetry(ref, 'customer-1', 'Ada', {
                  maxAttempts: 2,
                  when: [unavailable.reason],
                  backoff: { kind: 'fixed', delayMs: 10000 },
                }),
              },
            });
          }
          if (timer) {
            return Effect.promise(async () => {
              const {
                rows: [clock],
              } = await pool.query("SELECT clock_timestamp() + interval '4 seconds' AS deadline");
              const dueAt = clock.deadline.toISOString();
              return {
                kind: 'timer',
                dueAt,
                state: { step: 'resume', marker: 'saved-timer-state', dueAt },
              };
            });
          }
          return event
            ? Effect.promise(async () => {
                await pool.query(
                  `INSERT INTO "${tables.audit}" (run_id, occurrence_id) VALUES ($1, $2)`,
                  [ref.runId, event.occurrenceId],
                );
                return { kind: 'complete', result: event.occurrenceId };
              })
            : Effect.succeed({
                kind: 'event',
                state: eventDeadline ? { step: 'resume', marker: 'timed-out' } : state,
                event: {
                  id: 'retained-ready',
                  ...(eventDeadline ? { timeoutMs: 4000, onTimeout: 'continue' } : {}),
                  declaration: ready,
                  correlation: { ref: ref.runId },
                },
              });
        },
      },
    },
  }),
  run: () => Effect.dieMessage('Explicit execution required'),
});
const runtime = createLangGraphTaskExecutor({
  checkpointer: saver,
  ...(timerContinue ? { executionLeaseMs: 1_000 } : {}),
  pollEventDeadline: entityTasks
    ? entityTasks.pollEventDeadline
    : createPostgresTaskEventDeadlinePoller({
        pool,
        tables: tables.tasks,
        events: tables.events,
      }),
}).createRuntime(storage, {
  events: { runtime: events, declarations: [ready] },
});
runtime.register(task);

try {
  if (mode === 'wait') {
    await Effect.runPromise(runtime.start(task, undefined, ref));
  } else {
    const source = await Effect.runPromise(storage.loadSource(ref));
    const saved = await saver.getTuple({ configurable: { thread_id: source.runtime.runId } });
    if (!saved) throw new Error('Replacement worker could not reopen the SQLite checkpoint');
  }
  const deadline = Date.now() + 20_000;
  let reportedEventPoll = false;
  while (Date.now() < deadline) {
    if (mode === 'resume') {
      if (timer || eventDeadline || retry) {
        await Effect.runPromise(runtime.runTimersOnce());
      } else {
        await Effect.runPromise(runtime.runEventsOnce());
        if (!reportedEventPoll) {
          process.send({ eventPoll: true });
          reportedEventPoll = true;
        }
      }
    }
    const source = await Effect.runPromise(storage.loadSource(ref));
    const expectedStatus =
      mode === 'wait' ? 'waiting' : retry === 'exhausted' ? 'failed' : 'completed';
    if (source.error && source.status !== expectedStatus)
      throw new Error(JSON.stringify(source.error));
    if (!source.runtime.executionLease && source.status === expectedStatus) {
      const thread = await saver.getTuple({ configurable: { thread_id: source.runtime.runId } });
      if (!thread) throw new Error('SQLite did not persist the provider thread');
      process.send({
        pid: process.pid,
        runId: source.runId,
        status: source.status,
        waitingOn: source.checkpoint?.timer ? 'timer' : source.checkpoint?.eventWait?.kind,
        result: source.result,
        errorCode: source.error?.code,
        retry: source.checkpoint?.state?.retry,
        dueAt:
          source.checkpoint?.eventWait?.timeoutAt ??
          (source.checkpoint?.timer && new Date(source.checkpoint.timer.dueAtMs).toISOString()),
        providerThread: source.runtime.runId,
      });
      if (mode === 'wait') await new Promise(resolve => process.once('disconnect', resolve));
      break;
    }
    await delay(25);
  }
  if (Date.now() >= deadline) throw new Error('Worker did not reach the expected checkpoint');
} finally {
  saver.db.close();
  await pool.end();
  if (process.connected) process.disconnect();
}
