import { randomUUID } from 'node:crypto';

import {
  defineTask,
  defineTaskExecution,
  defineTaskExecutionStep,
} from '@ontahi/core/runtime/server';
import {
  createTaskEventResume,
  verifyTaskStorageConformance,
} from '@ontahi/core/runtime/server/tasks';
import { PostgrestClient } from '@supabase/postgrest-js';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Effect } from 'effect';
import { Client } from 'pg';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  checkpointRpcNames,
  verifyPostgrestCheckpointPersistence,
} from './checkpoint-persistence.test-support.js';
import { createSupabaseCheckpointWorker } from './checkpoint-worker.js';
import { entityEventRpcFixtureSql } from './entity-event-rpc.test-support.js';
import { supabaseTaskClaimRpcSql } from './task-claim-rpc-sql.js';
import {
  createSupabaseTaskStorage,
  verifySupabaseTaskRunSchema,
  type SupabaseTaskStorageClient,
} from './task-run-store.js';

describe('Supabase Task Storage through PostgREST', () => {
  let network: StartedNetwork;
  let database: StartedPostgreSqlContainer;
  let rest: StartedTestContainer;
  let administrator: Client;
  let baseUrl: string;

  beforeAll(async () => {
    network = await new Network().start();
    database = await new PostgreSqlContainer('postgres:17-alpine')
      .withPassword(randomUUID())
      .withNetwork(network)
      .withNetworkAliases('database')
      .start();
    administrator = new Client({ connectionString: database.getConnectionUri() });
    await administrator.connect();
    const password = randomUUID();
    await administrator.query(`
      create role task_user nologin;
      create role task_authenticator login noinherit password '${password}';
      ${entityEventRpcFixtureSql}
      grant task_user to task_authenticator;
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
      create policy task_runs_select on public.task_runs for select to task_user using (
        task_id like coalesce(
          current_setting('request.headers', true)::jsonb ->> 'x-task-prefix', ''
        ) || '%'
      );
      create policy task_runs_insert on public.task_runs for insert to task_user with check (
        task_id like coalesce(
          current_setting('request.headers', true)::jsonb ->> 'x-task-prefix', ''
        ) || '%'
      );
      create policy task_runs_update on public.task_runs for update to task_user using (
        task_id like coalesce(
          current_setting('request.headers', true)::jsonb ->> 'x-task-prefix', ''
        ) || '%'
      ) with check (
        task_id like coalesce(
          current_setting('request.headers', true)::jsonb ->> 'x-task-prefix', ''
        ) || '%'
      );
      create table public.incomplete_task_runs (like public.task_runs);
      alter table public.incomplete_task_runs drop column checkpoint;
      grant select on public.incomplete_task_runs to task_user;
      grant usage on schema public to task_user;
      grant select, insert, update on public.task_runs to task_user;
      ${supabaseTaskClaimRpcSql}
      revoke execute on function public.ontahi_claim_task_run(jsonb) from public;
      grant execute on function public.ontahi_claim_task_run(jsonb) to task_user;
      insert into public.task_runs
        (task_id, run_id, status, trigger, created_at, updated_at)
      values
        ('private.task', 'hidden', 'queued', '{"cause":"system"}', now(), now());
    `);
    rest = await new GenericContainer('postgrest/postgrest:v13.0.0')
      .withNetwork(network)
      .withEnvironment({
        PGRST_DB_URI: `postgres://task_authenticator:${password}@database:5432/${database.getDatabase()}`,
        PGRST_DB_SCHEMAS: 'public',
        PGRST_DB_ANON_ROLE: 'task_user',
      })
      .withExposedPorts(3000)
      .withWaitStrategy(Wait.forHttp('/', 3000))
      .start();
    baseUrl = `http://${rest.getHost()}:${rest.getMappedPort(3000)}`;
  }, 180_000);

  afterAll(async () => {
    await rest?.stop();
    await administrator?.end();
    await database?.stop();
    await network?.stop();
  }, 180_000);

  const storage = () =>
    createSupabaseTaskStorage({
      client: new PostgrestClient(baseUrl, {
        headers: { 'x-task-prefix': 'supabase-' },
      }) as unknown as SupabaseTaskStorageClient,
      now: () => '2026-10-15T00:00:00.000Z',
    });

  it('checks the adapter projection through PostgREST and reports a missing checkpoint', async () => {
    const client = new PostgrestClient(baseUrl) as unknown as SupabaseTaskStorageClient;
    await expect(verifySupabaseTaskRunSchema({ client })).resolves.toBeUndefined();
    await expect(
      verifySupabaseTaskRunSchema({ client, tableName: 'incomplete_task_runs' }),
    ).rejects.toThrow(/incomplete_task_runs.*checkpoint/);
  });

  it('passes the provider-neutral Task Storage conformance proof', async () => {
    await verifyTaskStorageConformance({
      createStorage: storage,
      identityPrefix: 'supabase-conformance',
    });
  });

  it('lets one independent client cancel a pending Event wait and keeps RLS authoritative', async () => {
    const first = storage();
    const second = storage();
    const ref = { taskId: 'supabase-export', runId: 'cancel-race' };
    await Effect.runPromise(first.create(ref));
    await Effect.runPromise(
      first.update(ref, {
        status: 'waiting',
        checkpoint: {
          version: 1,
          state: { step: 'wait' },
          eventWait: {
            id: 'ready',
            kind: 'event',
            eventId: 'ExportReady',
            eventVersion: 1,
            createdAt: '2026-10-15T00:00:00.000Z',
          },
        },
      }),
    );
    const results = await Promise.all([
      Effect.runPromise(first.cancelEvent(ref, 'ready', 'cancelled')),
      Effect.runPromise(second.cancelEvent(ref, 'ready', 'cancelled')),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    await expect(Effect.runPromise(first.listRecent(20))).resolves.not.toEqual(
      expect.arrayContaining([expect.objectContaining({ runId: 'hidden' })]),
    );
    await expect(
      Effect.runPromise(
        Effect.flip(first.getSnapshot({ taskId: 'private.task', runId: 'hidden' })),
      ),
    ).resolves.toMatchObject({ reason: 'task_run_not_found' });
  });

  it('publishes, settles and observes a fenced execution through PostgREST', async () => {
    const checkpoint = {
      version: 1,
      state: { step: 'finish', draft: 'durable draft' },
      eventWait: {
        id: 'ready',
        kind: 'event',
        eventId: 'ReportReady',
        eventVersion: 1,
        createdAt: '2026-10-15T00:00:00.000Z',
        correlation: { reportId: 'report-1' },
      },
    } as const;
    const occurrence = {
      kind: 'event-occurrence',
      occurrenceId: 'original-event',
      eventId: 'ReportReady',
      eventVersion: 1,
      occurredAt: '2026-10-15T00:00:00.000Z',
      causation: {
        kind: 'ingress' as const,
        provider: 'test',
        receivedAt: '2026-10-15T00:00:00.000Z',
        event: 'report.ready',
        deliveryId: 'original-ingress',
      },
      correlation: { reportId: 'report-1' },
      payload: { approved: true },
    } as const;
    await administrator.query(
      `insert into rpc_task_fixture.executions (id, status, revision, checkpoint, worker_visible) values
         ('original-run', 'waiting', 7, $1, true),
         ('hidden-run', 'waiting', 7, $1, false)`,
      [checkpoint],
    );
    const first = new PostgrestClient(baseUrl);
    const second = new PostgrestClient(baseUrl);
    const deliveryId = 'delivery:original-run:original-event';
    const publication = { order_id: 'report-order', event: occurrence };
    const publish = () => first.rpc('ontahi_test_publish_order_event', publication);
    const publishedRows = async () =>
      (
        await administrator.query(
          `select
         exists (select 1 from rpc_task_fixture.orders where id = 'report-order') as order_written,
         exists (select 1 from rpc_task_fixture.occurrences where id = 'original-event') as event_written,
         (select array_agg(id order by id) from rpc_task_fixture.deliveries
           where occurrence_id = 'original-event') as deliveries`,
        )
      ).rows[0];

    await administrator.query(`
      create function rpc_task_fixture.reject_publication() returns trigger
      language plpgsql set search_path = '' as $$
      begin
        if exists (select 1 from rpc_task_fixture.orders where id = 'report-order')
           and exists (select 1 from rpc_task_fixture.occurrences where id = new.occurrence_id) then
          raise exception 'forced delivery failure after business write and Event acceptance';
        end if;
        return new;
      end;
      $$;
      create trigger reject_publication before insert on rpc_task_fixture.deliveries
      for each row execute function rpc_task_fixture.reject_publication();
    `);
    try {
      const failure = await publish();
      expect(failure.error).toMatchObject({
        message: 'forced delivery failure after business write and Event acceptance',
      });
      expect(await publishedRows()).toEqual({
        order_written: false,
        event_written: false,
        deliveries: null,
      });
    } finally {
      await administrator.query('drop trigger reject_publication on rpc_task_fixture.deliveries');
    }
    await expect(publish()).resolves.toMatchObject({
      error: null,
      data: { orderId: 'report-order', occurrenceId: 'original-event' },
    });
    expect(await publishedRows()).toEqual({
      order_written: true,
      event_written: true,
      deliveries: [deliveryId],
    });

    const observe = (afterSequence: number | null, executionId = 'original-run') =>
      second.rpc('ontahi_test_observe_task', {
        execution_id: executionId,
        after_sequence: afterSequence,
      });
    await expect(observe(null)).resolves.toMatchObject({
      error: null,
      data: { sequence: 0, snapshot: { executionId: 'original-run', status: 'waiting' } },
    });
    await expect(observe(null, 'hidden-run')).resolves.toMatchObject({ error: null, data: null });
    const lease = (
      client: PostgrestClient,
      workerId: string,
      epoch: number | null = null,
      executionId = 'original-run',
    ) =>
      client.rpc('ontahi_test_lease_task', {
        execution_id: executionId,
        worker_id: workerId,
        expected_epoch: epoch,
      });
    const firstLease = await lease(first, 'first');
    expect(firstLease).toMatchObject({
      error: null,
      data: { epoch: 1, leaseUntil: expect.any(String) },
    });
    await expect(lease(second, 'second')).resolves.toMatchObject({ error: null, data: null });
    await expect(lease(second, 'second', null, 'hidden-run')).resolves.toMatchObject({
      error: null,
      data: null,
    });
    await expect(lease(second, 'second', 1)).resolves.toMatchObject({ error: null, data: null });
    await administrator.query(
      "update rpc_task_fixture.executions set lease_until = now() + interval '15 seconds' where id = 'original-run'",
    );
    const renewed = await lease(first, 'first', 1);
    expect(renewed).toMatchObject({ error: null, data: { epoch: 1 } });
    expect(Date.parse(renewed.data.leaseUntil)).toBeGreaterThanOrEqual(
      Date.parse(firstLease.data.leaseUntil),
    );
    await expect(lease(second, 'second')).resolves.toMatchObject({ error: null, data: null });

    await administrator.query(
      "update rpc_task_fixture.executions set lease_until = now() - interval '1 second' where id = 'original-run'",
    );
    await expect(lease(first, 'first', 1)).resolves.toMatchObject({ error: null, data: null });
    await expect(lease(second, 'second')).resolves.toMatchObject({
      error: null,
      data: { epoch: 2 },
    });

    const claim = (client: PostgrestClient, workerId: string, epoch: number) =>
      client.rpc('ontahi_test_claim_task_event', {
        execution_id: 'original-run',
        wait_id: 'ready',
        worker_id: workerId,
        expected_epoch: epoch,
      });
    await expect(claim(first, 'first', 1)).resolves.toMatchObject({ error: null, data: null });
    const claims = await Promise.all([claim(first, 'second', 2), claim(second, 'second', 2)]);
    expect(claims.map(result => result.error)).toEqual([null, null]);
    expect(claims.map(result => result.data)).toEqual(
      expect.arrayContaining([
        null,
        expect.objectContaining({
          deliveryId,
          attempt: 1,
          claimId: expect.any(String),
        }),
      ]),
    );
    const claimed = claims.find(result => result.data)?.data;
    if (!claimed) throw new Error('Expected one Event delivery claimant.');

    const command = {
      execution_id: 'original-run',
      wait_id: 'ready',
      expected_revision: 7,
      delivery_id: claimed.deliveryId,
      claim_id: claimed.claimId,
      consumer_id: 'second',
      expected_epoch: 2,
    };
    const consume = (client: PostgrestClient, input = command) =>
      client.rpc('ontahi_test_consume_task_event', input);
    const read = async () =>
      (
        await administrator.query(`
      select execution.status, execution.revision, execution.checkpoint,
             delivery.state, delivery.claim_id, delivery.acknowledged_at, delivery.attempt
        from rpc_task_fixture.executions as execution
        join rpc_task_fixture.deliveries as delivery on delivery.execution_id = execution.id
       where execution.id = 'original-run'
    `)
      ).rows[0];
    const before = await read();
    expect(before).toEqual({
      status: 'waiting',
      revision: 7,
      checkpoint,
      state: 'claimed',
      claim_id: claimed.claimId,
      acknowledged_at: null,
      attempt: 1,
    });

    await expect(
      consume(first, { ...command, consumer_id: 'first', expected_epoch: 1 }),
    ).resolves.toMatchObject({
      error: null,
      data: null,
    });
    await expect(consume(first, { ...command, claim_id: 'old-claim' })).resolves.toMatchObject({
      error: null,
      data: null,
    });
    await expect(
      consume(first, { ...command, execution_id: 'hidden-run', delivery_id: 'hidden-delivery' }),
    ).resolves.toMatchObject({ error: null, data: null });
    expect(await read()).toEqual(before);

    await administrator.query(`
      create function rpc_task_fixture.reject_acknowledgement() returns trigger
      language plpgsql set search_path = '' as $$
      begin
        if exists (
          select 1 from rpc_task_fixture.executions
           where id = new.execution_id and revision = 8 and checkpoint ->> 'eventSettled' = 'true'
        ) then
          raise exception 'forced Event acknowledgement failure after checkpoint advance';
        end if;
        return new;
      end;
      $$;
      create trigger reject_acknowledgement before update on rpc_task_fixture.deliveries
       for each row when (new.state = 'acknowledged')
       execute function rpc_task_fixture.reject_acknowledgement();
    `);
    try {
      const failure = await consume(first);
      expect(failure.error).toMatchObject({
        message: 'forced Event acknowledgement failure after checkpoint advance',
      });
      expect(await read()).toEqual(before);
      await expect(observe(0)).resolves.toMatchObject({ error: null, data: [] });
    } finally {
      await administrator.query(
        'drop trigger reject_acknowledgement on rpc_task_fixture.deliveries',
      );
    }

    const results = await Promise.all([consume(first), consume(second)]);
    expect(results.map(result => result.error)).toEqual([null, null]);
    expect(results.map(result => result.data)).toEqual(
      expect.arrayContaining([{ executionId: 'original-run', revision: 8 }, null]),
    );
    const after = await read();
    expect(after).toMatchObject({
      status: 'running',
      revision: 8,
      checkpoint: {
        version: 1,
        state: checkpoint.state,
        eventOccurrence: occurrence,
        eventSettled: true,
        eventResume: createTaskEventResume(checkpoint.eventWait, {
          claimId: claimed.claimId,
          consumerId: 'second',
          leaseExpiresAt: claimed.leaseUntil,
          delivery: {
            kind: 'event-delivery',
            deliveryId,
            subscriptionId: 'subscription:original-run',
            attempt: 1,
            occurrence,
          },
        }),
      },
      state: 'acknowledged',
      claim_id: null,
      acknowledged_at: expect.any(Date),
      attempt: 1,
    });
    expect(after.checkpoint).not.toHaveProperty('eventWait');
    await expect(consume(second)).resolves.toMatchObject({ error: null, data: null });
    expect(await read()).toEqual(after);

    await expect(
      first.rpc('ontahi_test_finish_task', {
        execution_id: 'original-run',
        worker_id: 'second',
        expected_epoch: 2,
        expected_revision: 8,
        result: { report: 'finished', note: null },
      }),
    ).resolves.toMatchObject({ error: null, data: true });

    const running = { sequence: 1, snapshot: { executionId: 'original-run', status: 'running' } };
    const completed = {
      sequence: 2,
      snapshot: {
        executionId: 'original-run',
        status: 'completed',
        result: { report: 'finished', note: null },
      },
    };
    const firstPage = await observe(0);
    expect(firstPage.error).toBeNull();
    expect(firstPage.data).toEqual([running]);
    await expect(observe(0)).resolves.toMatchObject({ error: null, data: [running] });
    const secondPage = await observe(running.sequence);
    expect(secondPage.error).toBeNull();
    expect(secondPage.data).toEqual([completed]);
    await expect(observe(completed.sequence)).resolves.toMatchObject({ error: null, data: [] });
    await expect(observe(null)).resolves.toMatchObject({ error: null, data: completed });

    await administrator.query(
      "delete from rpc_task_fixture.observations where execution_id = 'original-run' and sequence = 1",
    );
    const lostCursor = await observe(0);
    expect(lostCursor.error).toMatchObject({
      message: 'Task observation cursor fell behind the retained history',
    });
  });

  it('passes the shared checkpoint persistence conformance through PostgREST', async () => {
    await verifyPostgrestCheckpointPersistence({
      administrator,
      first: new PostgrestClient(baseUrl),
      second: new PostgrestClient(baseUrl),
    });
  });

  it('runs queued checkpoints and retained Event continuations with the Supabase worker', async () => {
    let preparations = 0;
    const task = defineTask<undefined, string>({
      id: 'SupabaseWorker.prepareReport',
      run: () => Effect.dieMessage('Expected explicit checkpoint steps.'),
      execution: defineTaskExecution<
        undefined,
        { step: 'prepare' } | { step: 'finish'; draft: string },
        string
      >({
        initial: () => ({ step: 'prepare' }),
        steps: {
          prepare: defineTaskExecutionStep({
            run: () =>
              Effect.sync(() => {
                preparations += 1;
                return {
                  kind: 'continue' as const,
                  state: { step: 'finish' as const, draft: 'persisted draft' },
                };
              }),
          }),
          finish: defineTaskExecutionStep({
            run: ({ state, event }) =>
              state.step === 'finish'
                ? Effect.succeed({ kind: 'complete', result: event?.occurrenceId ?? state.draft })
                : Effect.dieMessage('Expected persisted draft.'),
          }),
        },
      }),
    });
    const queued = { taskId: task.id, runId: 'queued' };
    const waiting = { taskId: task.id, runId: 'waiting' };
    for (const ref of [queued, waiting]) {
      const isWaiting = ref === waiting;
      await administrator.query(
        `insert into rpc_task_fixture.executions
         (id, task_id, run_id, status, revision, checkpoint, worker_visible)
         values ($1, $2, $3, $4, 0, $5, true)`,
        [
          JSON.stringify([ref.taskId, ref.runId]),
          ref.taskId,
          ref.runId,
          isWaiting ? 'waiting' : 'queued',
          isWaiting
            ? {
                version: 1,
                state: { step: 'finish', draft: 'retained draft' },
                eventWait: { id: 'ready', eventId: 'WorkerReportReady', eventVersion: 1 },
              }
            : { version: 1, state: { step: 'prepare' } },
        ],
      );
    }
    const firstClient = new PostgrestClient(baseUrl);
    const secondClient = new PostgrestClient(baseUrl);
    const first = createSupabaseCheckpointWorker({
      client: firstClient,
      workerId: 'worker-a',
      rpcNames: checkpointRpcNames,
      tasks: [task],
    });
    const second = createSupabaseCheckpointWorker({
      client: secondClient,
      workerId: 'worker-b',
      rpcNames: checkpointRpcNames,
      tasks: [task],
    });
    const run = Effect.runPromise;
    const results = await Promise.all([run(first.runOnce()), run(second.runOnce())]);
    expect(results.filter(Boolean)).toEqual([queued]);
    expect(preparations).toBe(1);
    await expect(run(first.runOnce())).resolves.toBeUndefined();

    const occurrenceId = 'worker-original-event';
    const published = await firstClient.rpc('ontahi_test_publish_order_event', {
      order_id: 'worker-order',
      event: {
        kind: 'event-occurrence',
        occurrenceId,
        eventId: 'WorkerReportReady',
        eventVersion: 1,
        occurredAt: '2026-10-15T00:00:00.000Z',
        payload: {},
      },
    });
    expect(published.error).toBeNull();

    const resumed = await Promise.all([run(first.runOnce()), run(second.runOnce())]);
    expect(resumed.filter(Boolean)).toEqual([waiting]);
    const states = await administrator.query(
      'select run_id, status, checkpoint, result from rpc_task_fixture.executions where task_id = $1 order by run_id',
      [task.id],
    );
    expect(states.rows).toEqual([
      { run_id: 'queued', status: 'completed', checkpoint: null, result: 'persisted draft' },
      { run_id: 'waiting', status: 'completed', checkpoint: null, result: occurrenceId },
    ]);
    const delivered = await administrator.query(
      'select state, attempt from rpc_task_fixture.deliveries where occurrence_id = $1',
      [occurrenceId],
    );
    expect(delivered.rows).toEqual([{ state: 'acknowledged', attempt: 1 }]);
  });

  it('rejects unsupported RPC protocol versions and cancellation states', async () => {
    const client = new PostgrestClient(baseUrl, {
      headers: { 'x-task-prefix': 'supabase-' },
    });
    const unsupported = await client.rpc('ontahi_claim_task_run', {
      command: { version: 2, action: 'claim-event' },
    });
    expect(unsupported.error?.message).toContain('Unsupported Ontahi Task claim RPC version');
    const invalidStatus = await client.rpc('ontahi_claim_task_run', {
      command: { version: 1, action: 'cancel-event', status: 'completed' },
    });
    expect(invalidStatus.error?.message).toContain('Unsupported Ontahi Task cancellation status');
  });
});
