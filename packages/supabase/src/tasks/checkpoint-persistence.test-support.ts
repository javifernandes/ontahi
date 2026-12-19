import type { TaskRunSource } from '@ontahi/core/runtime/server';
import { deferredTaskRuntimeName } from '@ontahi/core/runtime/server/tasks';
import type { PostgrestClient } from '@supabase/postgrest-js';
import { Effect } from 'effect';
import type { Client } from 'pg';
import { expect } from 'vitest';

import type {
  CheckpointLease,
  CheckpointPersistence,
} from '../../../sql/src/tasks/checkpoint-persistence.js';
import {
  checkpointRef,
  verifyCheckpointPersistence,
} from '../../../sql/src/tasks/checkpoint-persistence.test-support.js';

const lost = { reason: 'task_worker_lease_lost', message: 'The worker no longer owns this run.' };
const runtime = { name: deferredTaskRuntimeName };
const id = ({ taskId, runId }: ReturnType<typeof checkpointRef>) => JSON.stringify([taskId, runId]);

const createRpcCheckpointPersistence = (
  client: PostgrestClient,
  workerId: string,
): CheckpointPersistence => {
  const rpc = <T>(name: string, command: Record<string, unknown>) =>
    Effect.tryPromise({
      try: async () => {
        const { data, error } = await client.rpc(name, command);
        if (error) throw new Error(error.message);
        return data as T | null;
      },
      catch: cause => ({
        reason: 'task_run_store_failed',
        message: cause instanceof Error ? cause.message : String(cause),
      }),
    });

  return {
    claim: ref =>
      rpc<{ lease: CheckpointLease }>('ontahi_test_claim_checkpoint', {
        execution_id: id(ref),
        worker_id: workerId,
      }).pipe(Effect.map(result => result ?? undefined)),
    renew: (ref, lease) =>
      rpc('ontahi_test_lease_task', {
        execution_id: id(ref),
        worker_id: workerId,
        expected_epoch: lease.epoch,
      }).pipe(Effect.flatMap(result => (result ? Effect.void : Effect.fail(lost)))),
    write: (ref, lease, changes) =>
      rpc<Pick<TaskRunSource, 'status' | 'checkpoint' | 'result' | 'updatedAt'>>(
        'ontahi_test_write_checkpoint',
        {
          execution_id: id(ref),
          worker_id: workerId,
          expected_epoch: lease.epoch,
          changes,
        },
      ).pipe(
        Effect.flatMap(result =>
          result
            ? Effect.succeed({
                ...result,
                checkpoint: result.checkpoint ?? undefined,
                ...ref,
                input: undefined,
                trigger: { cause: 'system' },
                runtime,
              })
            : Effect.fail(lost),
        ),
      ),
  };
};

export const verifyPostgrestCheckpointPersistence = async ({
  administrator,
  first,
  second,
}: {
  administrator: Client;
  first: PostgrestClient;
  second: PostgrestClient;
}) => {
  const fencing = id(checkpointRef('fencing'));
  const event = id(checkpointRef('event'));
  let originalDeadline: Date;

  await verifyCheckpointPersistence({
    first: createRpcCheckpointPersistence(first, 'contract-first'),
    second: createRpcCheckpointPersistence(second, 'contract-second'),
    async seed(ref, checkpoint) {
      await administrator.query(
        `insert into rpc_task_fixture.executions (id, status, revision, checkpoint, worker_visible)
         values ($1, $2, 0, $3, true)`,
        [id(ref), checkpoint.eventWait ? 'waiting' : 'queued', checkpoint],
      );
    },
    async moveBeforeRenewal() {
      const { rows } = await administrator.query<{ lease_until: Date }>(
        `update rpc_task_fixture.executions set lease_until = clock_timestamp() + interval '2 seconds'
          where id = $1 returning lease_until`,
        [fencing],
      );
      originalDeadline = rows[0].lease_until;
    },
    async movePastOriginalDeadline() {
      await administrator.query(
        'select pg_sleep(greatest(0, extract(epoch from ($1::timestamptz - clock_timestamp()))))',
        [originalDeadline],
      );
    },
    async expireRenewedLease() {
      await administrator.query(
        "update rpc_task_fixture.executions set lease_until = clock_timestamp() - interval '1 second' where id = $1",
        [fencing],
      );
    },
    async read(ref) {
      const { rows } = await administrator.query(
        'select status, checkpoint, result from rpc_task_fixture.executions where id = $1',
        [id(ref)],
      );
      return { ...rows[0], checkpoint: rows[0].checkpoint ?? undefined };
    },
    async publishRetainedEvent() {
      const occurrenceId = 'contract-event';
      const { error } = await first.rpc('ontahi_test_publish_order_event', {
        order_id: 'contract-order',
        event: {
          kind: 'event-occurrence',
          occurrenceId,
          eventId: 'PersistenceReportReady',
          eventVersion: 1,
          occurredAt: '2026-10-15T00:00:00.000Z',
          correlation: { reportId: 'persistence' },
          payload: {},
        },
      });
      expect(error).toBeNull();
      return occurrenceId;
    },
    async failAfterCheckpoint() {
      await administrator.query(`
        create function rpc_task_fixture.reject_contract_settlement() returns trigger
        language plpgsql set search_path = '' as $$
        begin
          if exists (
            select 1 from rpc_task_fixture.executions
             where id = new.execution_id and checkpoint ->> 'eventSettled' = 'true'
          ) then
            raise exception 'forced atomic settlement rollback';
          end if;
          return new;
        end;
        $$;
        create trigger reject_contract_settlement before update on rpc_task_fixture.deliveries
        for each row when (new.state = 'acknowledged')
        execute function rpc_task_fixture.reject_contract_settlement();
      `);
      return async () => {
        await administrator.query(
          'drop trigger reject_contract_settlement on rpc_task_fixture.deliveries',
        );
      };
    },
    async delivery() {
      const { rows } = await administrator.query(
        'select state, attempt, occurrence_id as "occurrenceId" from rpc_task_fixture.deliveries where execution_id = $1',
        [event],
      );
      return rows[0];
    },
  });
};
