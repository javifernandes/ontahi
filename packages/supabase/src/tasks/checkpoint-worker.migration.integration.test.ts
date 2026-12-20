import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import {
  defineTask,
  defineTaskExecution,
  defineTaskExecutionStep,
} from '@ontahi/core/runtime/server';
import {
  createInProcessTaskRuntime,
  taskEventWaitSubscriptionId,
} from '@ontahi/core/runtime/server/tasks';
import { PostgrestClient } from '@supabase/postgrest-js';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Effect } from 'effect';
import { Client } from 'pg';
import { GenericContainer, Network, Wait } from 'testcontainers';
import { expect, it } from 'vitest';

import { createSupabaseCheckpointWorker } from './checkpoint-worker.js';
import { supabaseTaskClaimRpcSql } from './task-claim-rpc-sql.js';
import { createSupabaseTaskStorage, type SupabaseTaskStorageClient } from './task-run-store.js';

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
        await administrator.query(`
          create role legacy_task_worker nologin;
          create table public.task_runs (
            task_id text not null,
            run_id text not null,
            status text not null,
            input jsonb,
            trigger jsonb not null,
            subject jsonb,
            runtime jsonb,
            progress jsonb,
            checkpoint jsonb,
            result jsonb,
            execution_metadata jsonb,
            error jsonb,
            created_at timestamptz not null,
            started_at timestamptz,
            updated_at timestamptz not null,
            completed_at timestamptz,
            primary key (task_id, run_id)
          );
          alter table public.task_runs enable row level security;
          create policy legacy_tasks on public.task_runs to legacy_task_worker using (true);
          grant usage on schema public to legacy_task_worker;
          grant select, insert, update on public.task_runs to legacy_task_worker;
          create table public.ontahi_event_occurrences (
            occurrence_id text primary key,
            event_id text not null,
            event_version integer not null check (event_version > 0),
            occurred_at timestamptz not null,
            payload jsonb not null,
            correlation jsonb,
            causation jsonb
          );
          create table public.ontahi_event_subscriptions (
            subscription_id text primary key,
            event_id text not null,
            event_version integer not null check (event_version > 0),
            correlation jsonb not null default '{}'::jsonb,
            active boolean not null default true
          );
          create table public.ontahi_event_deliveries (
            delivery_id text primary key,
            subscription_id text not null references public.ontahi_event_subscriptions,
            occurrence_id text not null references public.ontahi_event_occurrences,
            state text not null default 'pending' check (state in ('pending', 'claimed', 'acknowledged', 'failed')),
            attempt integer not null default 0,
            available_at timestamptz not null default now(),
            failed_at timestamptz,
            failure_reason text,
            unique (subscription_id, occurrence_id)
          );
          grant select, insert on public.ontahi_event_occurrences, public.ontahi_event_subscriptions to legacy_task_worker;
          grant update on public.ontahi_event_subscriptions to legacy_task_worker;
          grant select, insert, update on public.ontahi_event_deliveries to legacy_task_worker;
          ${supabaseTaskClaimRpcSql}
          revoke all on function public.ontahi_claim_task_run(jsonb)
            from public, anon, authenticated, service_role;
          grant execute on function public.ontahi_claim_task_run(jsonb) to legacy_task_worker;
        `);
        for (const migration of [
          '001-checkpoint-worker.sql',
          '003-legacy-checkpoint-pilot.sql',
          '004-legacy-event-checkpoint-pilot.sql',
        ]) {
          await administrator.query(
            await readFile(new URL(`../../migrations/${migration}`, import.meta.url), 'utf8'),
          );
        }
        // Only the disposable database overrides the Timer clock. The real claim and list RPCs stay installed.
        await administrator.query(`
          create table ontahi_checkpoint.test_timer_clock (now_ms bigint not null);
          insert into ontahi_checkpoint.test_timer_clock values (0);
          grant select, update on ontahi_checkpoint.test_timer_clock to ontahi_checkpoint_worker;
          create or replace function ontahi_checkpoint.timer_now_ms()
          returns numeric language sql stable security invoker set search_path = ''
          as $$ select now_ms from ontahi_checkpoint.test_timer_clock $$;
          create function public.ontahi_test_set_timer_clock(current_ms bigint)
          returns void language sql volatile security invoker set search_path = ''
          as $$ update ontahi_checkpoint.test_timer_clock set now_ms = current_ms $$;
          revoke all on function public.ontahi_test_set_timer_clock(bigint)
            from public, anon, authenticated, service_role;
          grant execute on function public.ontahi_test_set_timer_clock(bigint) to ontahi_checkpoint_worker;
        `);
        await administrator.query(`
          grant anon, authenticated, service_role, ontahi_checkpoint_worker, ontahi_checkpoint_producer,
            legacy_task_worker, ontahi_checkpoint_migrator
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
          checkpoint: { version: 1 as const, state: { step: 'prepare' } },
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
          kind: 'event-occurrence' as const,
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

        const ingressRef = { taskId: 'Ingress.resume', runId: 'ingress' };
        const ingress = {
          provider: 'test',
          receivedAt: event.occurredAt,
          event: 'report.ready',
          deliveryId: 'ingress-delivery',
        };
        await expect(
          producer.rpc('ontahi_enqueue_checkpoint', {
            task_id: ingressRef.taskId,
            run_id: ingressRef.runId,
            checkpoint: {
              version: 1,
              state: { step: 'finish' },
              eventWait: {
                kind: 'event',
                id: 'ingress-ready',
                eventId: 'IngressReady',
                eventVersion: 1,
              },
            },
          }),
        ).resolves.toMatchObject({ error: null });
        await expect(
          producer.rpc('ontahi_publish_checkpoint_event', {
            event: {
              ...event,
              eventId: 'IngressReady',
              occurrenceId: 'original-ingress',
              causation: { kind: 'ingress', ...ingress },
            },
          }),
        ).resolves.toMatchObject({ error: null });
        const ingressClaim = await run(first.checkpointPersistence.claim(ingressRef));
        if (!ingressClaim?.lease) throw new Error('Expected the ingress Event claim.');
        await expect(
          run(first.checkpointPersistence.load(ingressRef, ingressClaim.lease)),
        ).resolves.toMatchObject({ checkpoint: { eventResume: { ingress } } });

        const enqueue = (runId: string, input: ReportInput) =>
          producer.rpc('ontahi_enqueue_checkpoint', { ...queued, run_id: runId, input });
        const runRace = async (runId: string) => {
          const candidates = await Promise.all([run(first.runOnce()), run(second.runOnce())]);
          expect(candidates.filter(Boolean)).toEqual([{ taskId: task.id, runId }]);
        };

        const setTimerClock = async (currentMs: number) =>
          expect(
            await workerClient.rpc('ontahi_test_set_timer_clock', {
              current_ms: currentMs,
            }),
          ).toMatchObject({ error: null });
        const dueMs = Date.UTC(2027, 0, 1);
        const dueAt = new Date(dueMs).toISOString();
        await setTimerClock(dueMs - 1);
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
        await setTimerClock(dueMs);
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

        const legacyClient = connect('legacy_task_worker');
        const legacyStorage = createSupabaseTaskStorage({
          client: legacyClient as unknown as SupabaseTaskStorageClient,
        });
        const legacyWorker = createInProcessTaskRuntime({
          storage: legacyStorage,
          deferExplicitExecution: true,
          supportsDurableTimers: true,
        });
        legacyWorker.register?.(task);
        const legacyRef = { taskId: task.id, runId: 'legacy-review' };
        const createLegacy = (ref: typeof legacyRef) =>
          run(
            legacyStorage.create({
              ...ref,
              input: { title: 'Legacy draft', review: true },
              runtime: { name: 'deferred-worker' },
            }),
          );
        const parkLegacy = async (ref: typeof legacyRef) => {
          await run(legacyStorage.update(ref, { checkpoint: queued.checkpoint }));
          expect(await run(legacyWorker.runCheckpoint(ref))).toBe(true);
        };
        await createLegacy(legacyRef);
        const migrate = (client: PostgrestClient, ref = legacyRef) =>
          client.rpc('ontahi_migrate_legacy_checkpoint', {
            task_id: ref.taskId,
            run_id: ref.runId,
          });
        const migrator = connect('ontahi_checkpoint_migrator');
        await expect(migrate(migrator)).resolves.toMatchObject({ error: { code: '55000' } });
        await parkLegacy(legacyRef);
        const legacySource = await run(legacyStorage.loadSource(legacyRef));
        expect(legacySource).toMatchObject({
          status: 'waiting',
          checkpoint: {
            state: { step: 'finish', title: 'Legacy draft' },
            interaction: { id: 'review-report', kind: 'approval' },
          },
        });
        await expect(inspect(legacyRef.runId)).resolves.toMatchObject({ error: null, data: null });
        for (const client of [legacyClient, producer, workerClient, connect('service_role')]) {
          expect((await migrate(client)).error).not.toBeNull();
        }
        const migrationAttempts = await Promise.all([
          migrate(migrator),
          migrate(connect('ontahi_checkpoint_migrator')),
        ]);
        expect(migrationAttempts).toMatchObject([
          { error: null, data: legacyRef },
          { error: null, data: legacyRef },
        ]);
        await expect(
          run(
            legacyStorage.claimInteraction(legacyRef, 'review-report', {
              version: 1,
              state: { step: 'finish', title: 'Legacy draft' },
              response: { interactionId: 'review-report', decision: 'reject' },
            }),
          ),
        ).resolves.toBeUndefined();
        await expect(run(legacyWorker.runCheckpoint(legacyRef))).resolves.toBe(false);
        await expect(
          legacyClient
            .from('task_runs')
            .update({ status: 'running' })
            .eq('task_id', legacyRef.taskId)
            .eq('run_id', legacyRef.runId),
        ).resolves.toMatchObject({ error: { code: '55000' } });
        await expect(inspect(legacyRef.runId)).resolves.toMatchObject({
          error: null,
          data: { ...legacyRef, status: 'waiting', interaction: { id: 'review-report' } },
        });
        await expect(
          producer.rpc('ontahi_respond_checkpoint_interaction', {
            task_id: legacyRef.taskId,
            run_id: legacyRef.runId,
            response: { interactionId: 'review-report', decision: 'approve' },
          }),
        ).resolves.toMatchObject({ error: null, data: legacyRef });
        await runRace(legacyRef.runId);
        await expect(inspect(legacyRef.runId)).resolves.toMatchObject({
          error: null,
          data: { ...legacyRef, status: 'completed', result: 'approve: Legacy draft' },
        });
        await expect(migrate(migrator)).resolves.toMatchObject({ error: null, data: legacyRef });
        await expect(run(reopened.runOnce())).resolves.toBeUndefined();

        const conflictingRef = { ...legacyRef, runId: 'legacy-conflict' };
        await createLegacy(conflictingRef);
        await parkLegacy(conflictingRef);
        await expect(
          enqueue(conflictingRef.runId, { title: 'Independent target' }),
        ).resolves.toMatchObject({ error: null, data: conflictingRef });
        await expect(migrate(migrator, conflictingRef)).resolves.toMatchObject({
          error: { code: '23505' },
        });
        await expect(run(legacyStorage.loadSource(conflictingRef))).resolves.toMatchObject({
          status: 'waiting',
          checkpoint: { interaction: { id: 'review-report' } },
        });
        await expect(
          run(
            legacyStorage.claimInteraction(conflictingRef, 'review-report', {
              version: 1,
              state: { step: 'finish', title: 'Legacy draft' },
              response: { interactionId: 'review-report', decision: 'reject' },
            }),
          ),
        ).resolves.toMatchObject({ status: 'running' });
        await expect(migrate(migrator, conflictingRef)).resolves.toMatchObject({
          error: { code: '55000' },
        });
        await expect(inspect(conflictingRef.runId)).resolves.toMatchObject({
          error: null,
          data: { ...conflictingRef, status: 'queued' },
        });

        const oldEvent = {
          ...event,
          occurrenceId: 'legacy-report-ready',
          correlation: {
            reportId: 'legacy-retained-report',
          },
        };
        const eventWait = {
          kind: 'event',
          id: 'legacy-ready',
          createdAt: oldEvent.occurredAt,
          eventId: oldEvent.eventId,
          eventVersion: oldEvent.eventVersion,
          correlation: oldEvent.correlation,
        } as const;
        const eventCheckpoint = {
          version: 1 as const,
          state: { step: 'finish', title: 'Saved before migration' },
          eventWait,
        };
        const originalEventRef = { taskId: task.id, runId: 'legacy-retained-report' };
        const holdingRef = { taskId: task.id, runId: 'legacy-in-flight-report' };
        const holdingDelivery = 'legacy-delivery-in-flight';
        const originalDelivery = 'legacy-delivery-original';
        await expect(
          legacyClient.from('ontahi_event_occurrences').insert({
            occurrence_id: oldEvent.occurrenceId,
            event_id: oldEvent.eventId,
            event_version: oldEvent.eventVersion,
            occurred_at: oldEvent.occurredAt,
            payload: oldEvent.payload,
            correlation: oldEvent.correlation,
          }),
        ).resolves.toMatchObject({ error: null });
        for (const { ref, deliveryId, claimed } of [
          { ref: holdingRef, deliveryId: holdingDelivery, claimed: true },
          { ref: originalEventRef, deliveryId: originalDelivery, claimed: false },
        ]) {
          await createLegacy(ref);
          await run(legacyStorage.update(ref, { status: 'waiting', checkpoint: eventCheckpoint }));
          const subscriptionId = taskEventWaitSubscriptionId(ref, eventWait.id);
          await expect(
            legacyClient.from('ontahi_event_subscriptions').insert({
              subscription_id: subscriptionId,
              event_id: oldEvent.eventId,
              event_version: oldEvent.eventVersion,
              correlation: oldEvent.correlation,
            }),
          ).resolves.toMatchObject({ error: null });
          await expect(
            legacyClient.from('ontahi_event_deliveries').insert({
              delivery_id: deliveryId,
              subscription_id: subscriptionId,
              occurrence_id: oldEvent.occurrenceId,
              state: claimed ? 'claimed' : 'pending',
              attempt: claimed ? 1 : 0,
            }),
          ).resolves.toMatchObject({ error: null });
        }

        const readLegacyDelivery = (deliveryId: string) =>
          legacyClient
            .from('ontahi_event_deliveries')
            .select('*')
            .eq('delivery_id', deliveryId)
            .single();
        await expect(migrate(migrator, holdingRef)).resolves.toMatchObject({
          error: { code: '55000' },
        });
        await expect(inspect(holdingRef.runId)).resolves.toMatchObject({ error: null, data: null });
        await expect(run(legacyStorage.loadSource(holdingRef))).resolves.toMatchObject({
          status: 'waiting',
          checkpoint: eventCheckpoint,
        });
        await expect(readLegacyDelivery(holdingDelivery)).resolves.toMatchObject({
          error: null,
          data: { state: 'claimed', attempt: 1 },
        });

        const unrelatedRef = { task_id: task.id, run_id: 'unrelated-event-wait' };
        await expect(
          producer.rpc('ontahi_enqueue_checkpoint', {
            ...unrelatedRef,
            checkpoint: eventCheckpoint,
          }),
        ).resolves.toMatchObject({ error: null });
        await expect(readLegacyDelivery(originalDelivery)).resolves.toMatchObject({
          error: null,
          data: { occurrence_id: oldEvent.occurrenceId, state: 'pending', attempt: 0 },
        });
        await expect(migrate(migrator, originalEventRef)).resolves.toMatchObject({
          error: null,
          data: originalEventRef,
        });
        await expect(inspect(originalEventRef.runId)).resolves.toMatchObject({
          error: null,
          data: { ...originalEventRef, status: 'waiting', settledEvents: [] },
        });
        await expect(
          legacyClient
            .from('ontahi_event_subscriptions')
            .update({ active: true })
            .eq('subscription_id', taskEventWaitSubscriptionId(originalEventRef, eventWait.id)),
        ).resolves.toMatchObject({ error: { code: '55000' } });
        // The old Event claim and the old TaskStorage claim both lose after the transfer.
        await expect(
          legacyClient
            .from('ontahi_event_deliveries')
            .update({ state: 'claimed', attempt: 1 })
            .eq('delivery_id', originalDelivery)
            .eq('state', 'pending')
            .select('delivery_id'),
        ).resolves.toMatchObject({
          error: null,
          data: [],
        });
        await expect(
          run(
            legacyStorage.claimEvent(originalEventRef, eventWait.id, {
              version: 1,
              state: eventCheckpoint.state,
              eventOccurrence: oldEvent,
            }),
          ),
        ).resolves.toBeUndefined();
        await expect(run(legacyWorker.runCheckpoint(originalEventRef))).resolves.toBe(false);
        // A remaining conflict run is queued, so use the migrated ref directly for the race.
        const eventTakeover = await Promise.all([
          run(first.runCheckpoint(originalEventRef)),
          run(reopened.runCheckpoint(originalEventRef)),
        ]);
        expect(eventTakeover.filter(Boolean)).toEqual([true]);
        await expect(inspect(originalEventRef.runId)).resolves.toMatchObject({
          error: null,
          data: {
            ...originalEventRef,
            status: 'completed',
            result: oldEvent.occurrenceId,
            settledEvents: [oldEvent.occurrenceId],
          },
        });
        await expect(migrate(migrator, originalEventRef)).resolves.toMatchObject({
          error: null,
          data: originalEventRef,
        });
        await expect(run(reopened.runCheckpoint(originalEventRef))).resolves.toBe(false);
        await expect(
          run(
            reopened.runCheckpoint({
              taskId: unrelatedRef.task_id,
              runId: unrelatedRef.run_id,
            }),
          ),
        ).resolves.toBe(false);
        await expect(readLegacyDelivery(originalDelivery)).resolves.toMatchObject({
          error: null,
          data: { state: 'failed', attempt: 0, failure_reason: 'ontahi-checkpoint-transfer' },
        });

        const legacyTimerRef = { taskId: task.id, runId: 'legacy-timer' };
        const legacyDueMs = dueMs + 10_000;
        await setTimerClock(legacyDueMs - 1);
        const legacyDueAt = new Date(legacyDueMs).toISOString();
        await run(
          legacyStorage.create({
            ...legacyTimerRef,
            input: { title: 'Scheduled before the cutover', dueAt: legacyDueAt },
            runtime: { name: 'deferred-worker' },
          }),
        );
        await parkLegacy(legacyTimerRef);
        await expect(run(legacyStorage.loadSource(legacyTimerRef))).resolves.toMatchObject({
          ...legacyTimerRef,
          status: 'waiting',
          checkpoint: {
            state: { step: 'finish', title: 'Scheduled before the cutover' },
            timer: { dueAtMs: legacyDueMs },
          },
        });
        await expect(migrate(migrator, legacyTimerRef)).resolves.toMatchObject({
          error: null,
          data: legacyTimerRef,
        });
        await expect(inspect(legacyTimerRef.runId)).resolves.toMatchObject({
          error: null,
          data: { ...legacyTimerRef, status: 'waiting', dueAtMs: legacyDueMs },
        });
        await expect(run(legacyStorage.loadSource(legacyTimerRef))).resolves.toMatchObject({
          status: 'cancelled',
        });
        await expect(
          legacyClient
            .from('task_runs')
            .update({ status: 'running' })
            .eq('task_id', legacyTimerRef.taskId)
            .eq('run_id', legacyTimerRef.runId),
        ).resolves.toMatchObject({ error: { code: '55000' } });

        const beforeDeadline = await run(first.checkpointPersistence.listRunnable([task.id], 32));
        expect(beforeDeadline).not.toContainEqual(legacyTimerRef);
        await expect(run(first.runCheckpoint(legacyTimerRef))).resolves.toBe(false);
        await expect(inspect(legacyTimerRef.runId)).resolves.toMatchObject({
          error: null,
          data: { status: 'waiting', dueAtMs: legacyDueMs },
        });
        await setTimerClock(legacyDueMs);
        const afterDeadline = await run(first.checkpointPersistence.listRunnable([task.id], 32));
        expect(afterDeadline).toContainEqual(legacyTimerRef);
        const timerTakeover = await Promise.all([
          run(legacyWorker.runCheckpoint(legacyTimerRef)),
          run(first.runCheckpoint(legacyTimerRef)),
          run(reopened.runCheckpoint(legacyTimerRef)),
        ]);
        expect(timerTakeover[0]).toBe(false);
        expect(timerTakeover.slice(1).filter(Boolean)).toEqual([true]);
        await expect(inspect(legacyTimerRef.runId)).resolves.toMatchObject({
          error: null,
          data: {
            ...legacyTimerRef,
            status: 'completed',
            dueAtMs: null,
            result: 'Scheduled before the cutover',
          },
        });
        await expect(migrate(migrator, legacyTimerRef)).resolves.toMatchObject({
          error: null,
          data: legacyTimerRef,
        });
        await expect(run(reopened.runCheckpoint(legacyTimerRef))).resolves.toBe(false);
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
