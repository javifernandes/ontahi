import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import {
  defineTask,
  defineTaskExecution,
  defineTaskExecutionStep,
} from '@ontahi/core/runtime/server';
import { PostgrestClient } from '@supabase/postgrest-js';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Effect } from 'effect';
import { Client } from 'pg';
import { GenericContainer, Network, Wait } from 'testcontainers';
import { expect, it } from 'vitest';

import { createSupabaseCheckpointWorker } from './checkpoint-worker.js';

const tokenForRole = (role: string, secret: string) => {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ role, exp: Math.floor(Date.now() / 1_000) + 300 }),
  ).toString('base64url');
  const body = `${header}.${payload}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
};

it('installs the checkpoint worker on a clean database and runs only through PostgREST', async () => {
  const network = await new Network().start();
  try {
    const database = await new PostgreSqlContainer('postgres:17-alpine')
      .withPassword(randomUUID())
      .withNetwork(network)
      .withNetworkAliases('database')
      .start();
    try {
      const restPassword = randomUUID();
      const jwtSecret = randomUUID() + randomUUID();
      const administrator = new Client({ connectionString: database.getConnectionUri() });
      await administrator.connect();
      try {
        await administrator.query(`
          create role anon nologin;
          create role authenticated nologin;
          create role service_role nologin;
          alter default privileges in schema public
            grant execute on functions to anon, authenticated, service_role;
          create role checkpoint_authenticator login noinherit password '${restPassword}';
        `);
        for (const migration of ['001-checkpoint-worker.sql', '002-checkpoint-waits.sql']) {
          await administrator.query(
            await readFile(new URL(`../../migrations/${migration}`, import.meta.url), 'utf8'),
          );
        }
        await administrator.query(`
          grant anon, authenticated, service_role, ontahi_checkpoint_worker, ontahi_checkpoint_producer
            to checkpoint_authenticator;
        `);
      } finally {
        await administrator.end();
      }

      // The migration connection is closed before any application action.
      const gateway = await new GenericContainer('postgrest/postgrest:v13.0.0')
        .withNetwork(network)
        .withEnvironment({
          PGRST_DB_URI: `postgres://checkpoint_authenticator:${restPassword}@database:5432/${database.getDatabase()}`,
          PGRST_DB_SCHEMAS: 'public',
          PGRST_DB_ANON_ROLE: 'anon',
          PGRST_JWT_SECRET: jwtSecret,
        })
        .withExposedPorts(3000)
        .withWaitStrategy(Wait.forHttp('/', 3000))
        .start();
      try {
        const baseUrl = `http://${gateway.getHost()}:${gateway.getMappedPort(3000)}`;
        const connect = (role: string) =>
          new PostgrestClient(baseUrl, {
            headers: { Authorization: `Bearer ${tokenForRole(role, jwtSecret)}` },
          });
        const producer = connect('ontahi_checkpoint_producer');
        const workerClient = connect('ontahi_checkpoint_worker');
        const publicClient = new PostgrestClient(baseUrl);
        type ReportInput = { title: string; review?: boolean; dueAt?: string };
        const task = defineTask<ReportInput, string>({
          id: 'Reports.prepare',
          run: () => Effect.dieMessage('Expected explicit checkpoint execution.'),
          execution: defineTaskExecution<
            ReportInput,
            { step: 'prepare' } | { step: 'finish'; title: string },
            string
          >({
            initial: () => ({ step: 'prepare' }),
            steps: {
              prepare: defineTaskExecutionStep({
                run: ({ input }) =>
                  Effect.sync(() => {
                    const state = { step: 'finish', title: input.title } as const;
                    if (input.dueAt) return { kind: 'timer', dueAt: input.dueAt, state };
                    if (input.review)
                      return {
                        kind: 'interaction',
                        state,
                        interaction: {
                          id: 'review-report',
                          prompt: 'Approve report?',
                          proposal: {
                            id: 'report-review',
                            summary: 'Review report',
                            requests: [{}],
                          },
                        },
                      };
                    return { kind: 'continue', state };
                  }),
              }),
              finish: defineTaskExecutionStep({
                run: ({ state, event, response }) =>
                  state.step === 'finish'
                    ? Effect.succeed({
                        kind: 'complete',
                        result:
                          event?.occurrenceId ??
                          (response && 'decision' in response
                            ? `${response.decision}: ${state.title}`
                            : state.title),
                      } as const)
                    : Effect.dieMessage('Expected saved report title.'),
              }),
            },
          }),
        });

        const queued = {
          task_id: task.id,
          run_id: 'queued',
          checkpoint: { version: 1, state: { step: 'prepare' } },
          input: { title: 'Saved report' },
        };
        for (const client of [
          publicClient,
          connect('authenticated'),
          connect('service_role'),
          producer,
        ]) {
          const denied = await client.rpc('ontahi_list_checkpoint_runs', {
            task_ids: [task.id],
            page_size: 10,
          });
          expect(denied.error).not.toBeNull();
        }
        const deniedEnqueue = await workerClient.rpc('ontahi_enqueue_checkpoint', queued);
        expect(deniedEnqueue.error).not.toBeNull();
        const privateSchema = await workerClient
          .schema('ontahi_checkpoint')
          .from('executions')
          .select('id');
        expect(privateSchema.error).toMatchObject({ code: 'PGRST106' });
        const workerSeesNoDeniedRun = await workerClient.rpc('ontahi_list_checkpoint_runs', {
          task_ids: [task.id],
          page_size: 10,
        });
        expect(workerSeesNoDeniedRun).toMatchObject({ error: null, data: [] });

        await expect(producer.rpc('ontahi_enqueue_checkpoint', queued)).resolves.toMatchObject({
          error: null,
          data: { taskId: task.id, runId: 'queued' },
        });
        await expect(
          producer.rpc('ontahi_enqueue_checkpoint', {
            task_id: task.id,
            run_id: 'waiting',
            checkpoint: {
              version: 1,
              state: { step: 'finish', title: 'Waiting report' },
              eventWait: {
                kind: 'event',
                id: 'ready',
                eventId: 'ReportReady',
                eventVersion: 1,
                correlation: { reportId: 'waiting' },
              },
            },
          }),
        ).resolves.toMatchObject({
          error: null,
          data: { taskId: task.id, runId: 'waiting' },
        });

        const first = createSupabaseCheckpointWorker({
          client: workerClient,
          workerId: 'first',
          tasks: [task],
        });
        const second = createSupabaseCheckpointWorker({
          client: connect('ontahi_checkpoint_worker'),
          workerId: 'second',
          tasks: [task],
        });
        const run = Effect.runPromise;
        const queuedClaims = await Promise.all([run(first.runOnce()), run(second.runOnce())]);
        expect(queuedClaims.filter(Boolean)).toEqual([{ taskId: task.id, runId: 'queued' }]);
        await expect(run(first.runOnce())).resolves.toBeUndefined();
        const inspect = (runId: string) =>
          producer.rpc('ontahi_inspect_checkpoint', { task_id: task.id, run_id: runId });
        await expect(inspect('queued')).resolves.toMatchObject({
          error: null,
          data: { status: 'completed', result: 'Saved report', settledEvents: [] },
        });

        const event = {
          kind: 'event-occurrence',
          occurrenceId: 'retained-report',
          eventId: 'ReportReady',
          eventVersion: 1,
          occurredAt: '2026-12-20T00:00:00.000Z',
          payload: {},
          correlation: { reportId: 'waiting' },
        };
        await expect(
          producer.rpc('ontahi_publish_checkpoint_event', { event }),
        ).resolves.toMatchObject({
          error: null,
          data: { occurrenceId: event.occurrenceId },
        });
        const eventClaims = await Promise.all([run(first.runOnce()), run(second.runOnce())]);
        expect(eventClaims.filter(Boolean)).toEqual([{ taskId: task.id, runId: 'waiting' }]);
        await expect(inspect('waiting')).resolves.toMatchObject({
          error: null,
          data: {
            status: 'completed',
            result: event.occurrenceId,
            settledEvents: [event.occurrenceId],
          },
        });
        await expect(run(second.runOnce())).resolves.toBeUndefined();

        const enqueue = (runId: string, input: ReportInput) =>
          producer.rpc('ontahi_enqueue_checkpoint', { ...queued, run_id: runId, input });
        const runRace = async (runId: string) => {
          const candidates = await Promise.all([run(first.runOnce()), run(second.runOnce())]);
          expect(candidates.filter(Boolean)).toEqual([{ taskId: task.id, runId }]);
        };

        const dueAt = new Date(Date.now() + 5_000).toISOString();
        await expect(enqueue('timer', { title: 'Scheduled report', dueAt })).resolves.toMatchObject(
          {
            error: null,
          },
        );
        await expect(run(first.runOnce())).resolves.toEqual({ taskId: task.id, runId: 'timer' });
        await expect(inspect('timer')).resolves.toMatchObject({
          error: null,
          data: { status: 'waiting', dueAtMs: Date.parse(dueAt) },
        });
        await expect(run(second.runOnce())).resolves.toBeUndefined();
        await expect(run(second.runCheckpoint({ taskId: task.id, runId: 'timer' }))).resolves.toBe(
          false,
        );
        await new Promise(resolve =>
          setTimeout(resolve, Math.max(0, Date.parse(dueAt) - Date.now()) + 100),
        );
        // Reopen with independent workers after the timer has been persisted.
        const reopened = createSupabaseCheckpointWorker({
          client: connect('ontahi_checkpoint_worker'),
          workerId: 'reopened',
          tasks: [task],
        });
        const timerClaims = await Promise.all([run(reopened.runOnce()), run(second.runOnce())]);
        expect(timerClaims.filter(Boolean)).toEqual([{ taskId: task.id, runId: 'timer' }]);
        await expect(inspect('timer')).resolves.toMatchObject({
          error: null,
          data: { status: 'completed', dueAtMs: null, result: 'Scheduled report' },
        });

        await expect(
          enqueue('review', { title: 'Draft report', review: true }),
        ).resolves.toMatchObject({
          error: null,
        });
        await expect(run(first.runOnce())).resolves.toEqual({ taskId: task.id, runId: 'review' });
        await expect(inspect('review')).resolves.toMatchObject({
          error: null,
          data: { status: 'waiting', interaction: { id: 'review-report', kind: 'approval' } },
        });
        await expect(run(reopened.runOnce())).resolves.toBeUndefined();

        const respond = (
          client: PostgrestClient,
          decision: string,
          interactionId = 'review-report',
        ) =>
          client.rpc('ontahi_respond_checkpoint_interaction', {
            task_id: task.id,
            run_id: 'review',
            response: { interactionId, decision },
          });
        for (const client of [
          publicClient,
          connect('authenticated'),
          connect('service_role'),
          workerClient,
        ]) {
          expect((await respond(client, 'approve')).error).not.toBeNull();
        }
        await expect(respond(producer, 'approve', 'old-review')).resolves.toMatchObject({
          error: null,
          data: null,
        });
        await expect(respond(producer, 'invalid')).resolves.toMatchObject({
          error: { code: '22023' },
        });
        const decisions = ['approve', 'reject'];
        const replies = await Promise.all(
          decisions.map(decision => respond(connect('ontahi_checkpoint_producer'), decision)),
        );
        expect(replies.map(reply => reply.error)).toEqual([null, null]);
        expect(replies.filter(reply => reply.data !== null)).toHaveLength(1);
        const recordedDecision = decisions[replies.findIndex(reply => reply.data !== null)];
        await runRace('review');
        await expect(inspect('review')).resolves.toMatchObject({
          error: null,
          data: {
            status: 'completed',
            interaction: null,
            result: `${recordedDecision}: Draft report`,
          },
        });
        await expect(respond(producer, recordedDecision!)).resolves.toMatchObject({
          error: null,
          data: null,
        });
      } finally {
        await gateway.stop();
      }
    } finally {
      await database.stop();
    }
  } finally {
    await network.stop();
  }
}, 180_000);
