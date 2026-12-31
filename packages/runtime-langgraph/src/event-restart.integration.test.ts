import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { graphSchema } from '@ontahi/core';
import { createEventApplication, defineEvent } from '@ontahi/core/runtime/server';
import { pollTaskEventWait } from '@ontahi/core/runtime/server/tasks';
import { createPostgresEventRuntime, createPostgresEventSchemaSql } from '@ontahi/postgres/events';
import { createPostgresTaskSchemaSql, createPostgresTaskStorage } from '@ontahi/postgres/tasks';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Effect } from 'effect';
import { Pool } from 'pg';
import { expect, it, vi } from 'vitest';

type WorkerCheckpoint = {
  pid: number;
  runId: string;
  status: string;
  waitingOn?: string;
  dueAt?: string;
  errorCode?: string;
  retry?: { attempt: number; policy: { maxAttempts: number }; prepared: { providerKey: string } };
  result?: string;
  providerThread: string;
};

const startWorker = (
  connectionString: string,
  options: {
    mode: 'wait' | 'resume';
    timer: boolean;
    entityBinding: boolean;
    eventDeadline: boolean;
    claimBarrier?: boolean;
    timerContinue?: boolean;
    interruptAfterContinue?: boolean;
    retry?: 'success' | 'exhausted';
    sqlitePath: string;
    tables: {
      tasks: { runs: string };
      events: { occurrences: string; subscriptions: string; deliveries: string };
      audit: string;
    };
    ref: { taskId: string; runId: string };
  },
) => {
  const worker = fork(
    fileURLToPath(new URL('../test/fixtures/event-worker.mjs', import.meta.url)),
    [JSON.stringify(options)],
    {
      execArgv: [],
      env: { ...process.env, ONTAHI_POSTGRES_TEST_URL: connectionString },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    },
  );
  let diagnostics = '';
  worker.stderr?.setEncoding('utf8').on('data', data => {
    diagnostics += data;
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
    worker.once('exit', (code, signal) => resolve({ code, signal }));
    worker.once('error', () => resolve({ code: null, signal: null }));
  });
  const exitBeforeCheckpoint = exited.then(() => {
    throw new Error(`LangGraph worker exited before checkpoint: ${diagnostics}`);
  });
  const signal = (key: string) =>
    new Promise<void>(resolve => {
      worker.on('message', message => {
        if (typeof message === 'object' && message && key in message) resolve();
      });
    });
  const eventPoll = signal('eventPoll');
  const atClaim = signal('atClaim');
  const continued = signal('continued');
  const result = Promise.race([
    new Promise<WorkerCheckpoint>(resolve => {
      worker.on('message', message => {
        if (typeof message === 'object' && message && 'status' in message)
          resolve(message as WorkerCheckpoint);
      });
    }),
    exitBeforeCheckpoint,
  ]);
  void result.catch(() => {});
  return {
    worker,
    result,
    exited,
    waitForEventPoll: () => Promise.race([eventPoll, exitBeforeCheckpoint]),
    waitForClaim: () => Promise.race([atClaim, exitBeforeCheckpoint]),
    waitForContinue: () => Promise.race([continued, exitBeforeCheckpoint]),
  };
};

it.each([
  'event',
  'event already claimed',
  'entity event',
  'entity timer',
  'entity timer interrupted',
  'entity event wins',
  'entity deadline wins',
  'timer',
  'event wins',
  'deadline wins',
  'retry succeeds',
  'retry exhausts',
] as const)(
  'recovers the same LangGraph run after worker death without observation (%s)',
  async kind => {
    const retry: 'success' | 'exhausted' | undefined =
      kind === 'retry succeeds' ? 'success' : kind === 'retry exhausts' ? 'exhausted' : undefined;
    const entityBinding = kind.startsWith('entity ');
    const timerContinue = kind === 'entity timer interrupted';
    const timer =
      kind === 'timer' || kind === 'entity timer' || timerContinue || retry !== undefined;
    const eventDeadline = kind.endsWith(' wins');
    const eventWins = kind.endsWith('event wins');
    const external = entityBinding ? undefined : process.env.ONTAHI_POSTGRES_TEST_URL;
    const container = external
      ? undefined
      : await new PostgreSqlContainer('postgres:17-alpine').start();
    const connectionString = external ?? container!.getConnectionUri();
    const pool = new Pool({ connectionString });
    const directory = await mkdtemp(join(tmpdir(), 'ontahi-langgraph-event-'));
    const prefix = `lg_event_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const tables = {
      tasks: { runs: `${prefix}_runs` },
      events: entityBinding
        ? {
            occurrences: 'ontahi_event_occurrences',
            subscriptions: 'ontahi_event_subscriptions',
            deliveries: 'ontahi_event_deliveries',
          }
        : {
            occurrences: `${prefix}_occurrences`,
            subscriptions: `${prefix}_subscriptions`,
            deliveries: `${prefix}_deliveries`,
          },
      audit: `${prefix}_audit`,
    };
    const ref = { taskId: 'LangGraph.restart-event', runId: 'original-run' };
    const sqlitePath = join(directory, 'checkpoints.sqlite');
    const workers: ReturnType<typeof startWorker>[] = [];
    try {
      for (const sql of entityBinding
        ? []
        : [
            ...createPostgresTaskSchemaSql(tables.tasks),
            ...createPostgresEventSchemaSql(tables.events),
          ]) {
        await pool.query(sql);
      }
      await pool.query(
        `CREATE TABLE "${tables.audit}" (run_id text NOT NULL, occurrence_id text NOT NULL, executed_at timestamptz DEFAULT clock_timestamp())`,
      );

      const first = startWorker(connectionString, {
        mode: 'wait',
        timer,
        timerContinue,
        entityBinding,
        eventDeadline,
        retry,
        sqlitePath,
        tables,
        ref,
      });
      workers.push(first);
      const waiting = await first.result;
      expect(waiting).toMatchObject({
        pid: first.worker.pid,
        runId: ref.runId,
        status: 'waiting',
        waitingOn: timer ? 'timer' : 'event',
      });
      if (timer || eventDeadline) {
        expect(waiting.dueAt).toEqual(expect.any(String));
        const {
          rows: [clock],
        } = await pool.query<{ before_deadline: boolean }>(
          'SELECT clock_timestamp() < $1::timestamptz AS before_deadline',
          [waiting.dueAt],
        );
        expect(clock?.before_deadline).toBe(true);
      }
      if (retry) {
        expect(waiting.retry).toMatchObject({
          attempt: 2,
          policy: { maxAttempts: 2 },
          prepared: { providerKey: expect.stringMatching(/^[a-f0-9]{64}$/) },
        });
        const firstAttempt = await pool.query(`SELECT occurrence_id FROM "${tables.audit}"`);
        expect(firstAttempt.rows).toEqual([{ occurrence_id: waiting.retry!.prepared.providerKey }]);
      }
      expect(first.worker.kill('SIGKILL')).toBe(true);
      await expect(first.exited).resolves.toMatchObject({ signal: 'SIGKILL' });

      if (kind === 'event' || kind === 'entity event' || kind === 'event already claimed') {
        expect(waiting.dueAt).toBeUndefined();
      }

      const publishEvents = async () => {
        const {
          rows: [clock],
        } = await pool.query<{ current_time: Date }>('SELECT clock_timestamp() AS current_time');
        const ready = defineEvent({
          id: 'LangGraphIntegrationReady',
          version: 1,
          description: 'Callback for the LangGraph restart integration test.',
          payload: graphSchema.object({ ref: graphSchema.string() }),
        });
        const { api } = createEventApplication({
          runtime: createPostgresEventRuntime({
            pool,
            tables: tables.events,
            now: () => clock!.current_time,
          }),
          declarations: [ready],
        });
        const publish = (runId: string) =>
          api.ingest(ready, {
            payload: { ref: runId },
            correlation: { ref: runId },
            ingress: {
              provider: 'integration',
              deliveryId: runId,
              receivedAt: new Date().toISOString(),
            },
          });
        const unrelated = await publish('unrelated-run');
        const matching = await publish(ref.runId);
        const duplicate = await publish(ref.runId);
        expect(duplicate.occurrenceId).not.toBe(matching.occurrenceId);
        return { matching, duplicate, unrelated };
      };
      let events =
        eventWins || kind === 'event already claimed' ? await publishEvents() : undefined;
      if (kind === 'event already claimed') {
        const storage = createPostgresTaskStorage({ pool, tables: tables.tasks });
        const eventRuntime = createPostgresEventRuntime({ pool, tables: tables.events });
        const waitingSource = await Effect.runPromise(storage.loadSource(ref));
        await expect(
          pollTaskEventWait(storage, waitingSource, eventRuntime),
        ).resolves.toMatchObject({
          status: 'running',
        });
        // The claim is durable, but nobody has acknowledged delivery or launched the continuation.
      }
      if (eventDeadline) {
        const dueAt = Date.parse(waiting.dueAt!);
        if (events) expect(Date.parse(events.matching.occurredAt)).toBeLessThan(dueAt);
        await vi.waitFor(
          async () => {
            const {
              rows: [clock],
            } = await pool.query<{ due: boolean }>(
              'SELECT clock_timestamp() >= $1::timestamptz AS due',
              [waiting.dueAt],
            );
            expect(clock?.due).toBe(true);
          },
          { timeout: 8000 },
        );
        const late = await publishEvents();
        expect(Date.parse(late.matching.occurredAt)).toBeGreaterThanOrEqual(dueAt);
      }
      const replacementOptions = {
        mode: 'resume' as const,
        timer,
        timerContinue,
        entityBinding,
        eventDeadline,
        retry,
        sqlitePath,
        tables,
        ref,
      };
      const claimBarrier = entityBinding && (timer || eventDeadline) && !timerContinue;
      let second = startWorker(connectionString, {
        ...replacementOptions,
        claimBarrier,
        interruptAfterContinue: timerContinue,
      });
      workers.push(second);
      if (kind === 'event' || kind === 'entity event') {
        const competitor = startWorker(connectionString, replacementOptions);
        workers.push(competitor);
        const competingResult = Promise.all([second.result, competitor.result]);
        await Promise.race([
          Promise.all([second.waitForEventPoll(), competitor.waitForEventPoll()]),
          competingResult.then(() => {
            throw new Error('Event continuation finished before a matching Event was published');
          }),
        ]);
        expect((await pool.query(`SELECT run_id FROM "${tables.audit}"`)).rows).toEqual([]);
        const [published, [, competing]] = await Promise.all([publishEvents(), competingResult]);
        events = published;
        expect(competing).toMatchObject({
          pid: competitor.worker.pid,
          runId: ref.runId,
          status: 'completed',
        });
        expect(competitor.worker.pid).not.toBe(second.worker.pid);
        await expect(competitor.exited).resolves.toMatchObject({ code: 0 });
      }
      if (timerContinue) {
        await second.waitForContinue();
        expect(second.worker.kill('SIGKILL')).toBe(true);
        await expect(second.exited).resolves.toMatchObject({ signal: 'SIGKILL' });
        second = startWorker(connectionString, replacementOptions);
        workers.push(second);
      }
      if (claimBarrier) {
        const competitor = startWorker(connectionString, { ...replacementOptions, claimBarrier });
        workers.push(competitor);
        await Promise.all([second.waitForClaim(), competitor.waitForClaim()]);
        expect((await pool.query(`SELECT run_id FROM "${tables.audit}"`)).rows).toEqual([]);
        second.worker.send('claim');
        competitor.worker.send('claim');
        await expect(competitor.result).resolves.toMatchObject({
          runId: ref.runId,
          status: 'completed',
        });
        await expect(competitor.exited).resolves.toMatchObject({ code: 0 });
      }
      const completed = await second.result;
      expect(completed).toMatchObject({
        pid: second.worker.pid,
        runId: ref.runId,
        status: retry === 'exhausted' ? 'failed' : 'completed',
        ...(timerContinue ? {} : { providerThread: waiting.providerThread }),
      });
      if (retry === 'exhausted') {
        expect(completed.errorCode).toBe('task_effect_retry_exhausted');
      } else if (retry) {
        expect(completed.result).toBe('customer-1');
      } else if (events) {
        expect([events.matching.occurrenceId, events.duplicate.occurrenceId]).toContain(
          completed.result,
        );
      } else {
        expect(completed.result).toBe(timer ? 'saved-timer-state' : 'timed-out');
      }
      expect(second.worker.pid).not.toBe(first.worker.pid);
      await expect(second.exited).resolves.toMatchObject({ code: 0 });
      if (entityBinding && !timer) {
        const deliveries = await pool.query(
          `SELECT occurrence_id FROM "${tables.events.deliveries}" WHERE state = 'acknowledged'`,
        );
        expect(deliveries.rows).toEqual(
          kind === 'entity deadline wins' ? [] : [{ occurrence_id: completed.result }],
        );
      }
      const audit = await pool.query(
        `SELECT run_id, occurrence_id, executed_at FROM "${tables.audit}"`,
      );
      if (retry) {
        expect(audit.rows).toHaveLength(2);
        expect(audit.rows.map(row => row.occurrence_id)).toEqual([
          waiting.retry!.prepared.providerKey,
          waiting.retry!.prepared.providerKey,
        ]);
        const lastAttempt = Math.max(...audit.rows.map(row => row.executed_at.getTime()));
        expect(lastAttempt).toBeGreaterThanOrEqual(Date.parse(waiting.dueAt!));
      } else {
        expect(audit.rows).toHaveLength(1);
        expect(audit.rows[0]).toMatchObject({ run_id: ref.runId, occurrence_id: completed.result });
        expect(audit.rows[0].occurrence_id).not.toBe(events?.unrelated.occurrenceId);
        if (eventDeadline) {
          expect(audit.rows[0].executed_at.getTime()).toBeGreaterThanOrEqual(
            Date.parse(waiting.dueAt!),
          );
        }
      }
    } finally {
      for (const { worker, exited } of workers) {
        if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
        await exited;
      }
      try {
        const names = [tables.audit, tables.tasks.runs, ...Object.values(tables.events)];
        await pool.query(
          `DROP TABLE IF EXISTS ${names.map(name => `"${name}"`).join(', ')} CASCADE`,
        );
      } finally {
        await pool.end();
        await container?.stop();
        await rm(directory, { recursive: true, force: true });
      }
    }
  },
  120_000,
);
