import type { PostgrestClient } from '@supabase/postgrest-js';
import type { Client } from 'pg';
import { expect } from 'vitest';

import {
  checkpointRef,
  verifyCheckpointPersistence,
} from '../../../sql/src/tasks/checkpoint-persistence.test-support.js';

import { createSupabaseCheckpointWorker } from './checkpoint-worker.js';

export const checkpointRpcNames = {
  claim: 'ontahi_test_claim_checkpoint',
  load: 'ontahi_test_load_checkpoint',
  renew: 'ontahi_test_lease_task',
  write: 'ontahi_test_write_checkpoint',
  listRunnable: 'ontahi_test_list_checkpoint_runs',
};

const id = ({ taskId, runId }: ReturnType<typeof checkpointRef>) => JSON.stringify([taskId, runId]);

export const verifyPostgrestCheckpointPersistence = async ({
  administrator,
  first,
  second,
}: {
  administrator: Client;
  first: PostgrestClient;
  second: PostgrestClient;
}) => {
  const event = id(checkpointRef('event'));
  const start = Date.UTC(2027, 0, 1);
  const setClock = (instant: number | null) =>
    administrator.query('update rpc_task_fixture.clock set instant = $1', [
      instant === null ? null : new Date(instant),
    ]);

  await setClock(start);
  try {
    await verifyCheckpointPersistence({
      first: createSupabaseCheckpointWorker({
        tasks: [],
        client: first,
        workerId: 'contract-first',
        rpcNames: checkpointRpcNames,
      }).checkpointPersistence,
      second: createSupabaseCheckpointWorker({
        tasks: [],
        client: second,
        workerId: 'contract-second',
        rpcNames: checkpointRpcNames,
      }).checkpointPersistence,
      async seed(ref, checkpoint) {
        await administrator.query(
          `insert into rpc_task_fixture.executions (id, status, revision, checkpoint, worker_visible, task_id, run_id)
         values ($1, $2, 0, $3, true, $4, $5)`,
          [id(ref), checkpoint.eventWait ? 'waiting' : 'queued', checkpoint, ref.taskId, ref.runId],
        );
      },
      async moveBeforeRenewal() {
        await setClock(start + 50_000);
      },
      async movePastOriginalDeadline() {
        await setClock(start + 60_001);
      },
      async expireRenewedLease() {
        await setClock(start + 110_001);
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
  } finally {
    await setClock(null);
  }
};
