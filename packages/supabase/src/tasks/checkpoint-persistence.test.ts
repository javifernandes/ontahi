import { Effect } from 'effect';
import { expect, it, vi } from 'vitest';

import { createSupabaseCheckpointPersistence } from './checkpoint-persistence.js';
import { createSupabaseCheckpointWorker } from './checkpoint-worker.js';

const ref = { taskId: 'Report.prepare', runId: 'first' };
const id = JSON.stringify([ref.taskId, ref.runId]);
const lease = { id, epoch: 2 };
const run = Effect.runPromise;

it('passes the fence and an explicit checkpoint clear to the host RPC', async () => {
  const rpc = vi.fn().mockResolvedValue({
    data: {
      ...ref,
      status: 'completed',
      updatedAt: '2026-01-01T00:00:00.000Z',
      trigger: { cause: 'system' },
      checkpoint: null,
    },
    error: null,
  });
  const persistence = createSupabaseCheckpointPersistence({ client: { rpc }, workerId: 'worker' });
  const source = await run(
    persistence.write(ref, lease, { status: 'completed', checkpoint: null }),
  );
  expect(source).toMatchObject({ ...ref, status: 'completed', checkpoint: undefined });
  expect(rpc).toHaveBeenCalledWith('ontahi_write_checkpoint', {
    execution_id: id,
    worker_id: 'worker',
    expected_epoch: 2,
    changes: { status: 'completed', checkpoint: null },
  });
});

it('rejects a fence for another execution before making a request', async () => {
  const rpc = vi.fn();
  const persistence = createSupabaseCheckpointPersistence({ client: { rpc }, workerId: 'worker' });
  const result = await run(Effect.either(persistence.renew({ ...ref, runId: 'other' }, lease)));
  expect(result).toMatchObject({ _tag: 'Left', left: { reason: 'task_worker_lease_lost' } });
  expect(rpc).not.toHaveBeenCalled();
});

it('distinguishes RPC failures, malformed claims and the loss of a lease', async () => {
  const rpc = vi
    .fn()
    .mockResolvedValueOnce({ data: null, error: { message: 'Forbidden' } })
    .mockResolvedValueOnce({ data: { lease: { id, epoch: 0 } }, error: null })
    .mockResolvedValueOnce({ data: null, error: null });
  const persistence = createSupabaseCheckpointPersistence({ client: { rpc }, workerId: 'worker' });
  await expect(run(Effect.either(persistence.claim(ref)))).resolves.toMatchObject({
    _tag: 'Left',
    left: { reason: 'task_run_store_failed', message: 'Forbidden' },
  });
  await expect(run(Effect.either(persistence.claim(ref)))).resolves.toMatchObject({
    _tag: 'Left',
    left: { reason: 'task_run_store_failed' },
  });
  await expect(run(Effect.either(persistence.load(ref, lease)))).resolves.toMatchObject({
    _tag: 'Left',
    left: { reason: 'task_worker_lease_lost' },
  });
});

it('does not poll without registered Tasks and validates the poll interval', async () => {
  const rpc = vi.fn();
  const worker = createSupabaseCheckpointWorker({ client: { rpc }, workerId: 'worker', tasks: [] });
  await expect(run(worker.runOnce())).resolves.toBeUndefined();
  const invalid = await run(Effect.either(worker.runWorker({ pollIntervalMs: 0 })));
  expect(invalid).toMatchObject({
    _tag: 'Left',
    left: { reason: 'task_worker_invalid_poll_interval' },
  });
  expect(rpc).not.toHaveBeenCalled();
});
