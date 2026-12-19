import type { TaskFailure, TaskRunIdentity, TaskRunSource } from '@ontahi/core/runtime/server';
import type { CheckpointChanges, CheckpointLease, CheckpointPersistence } from '@ontahi/sql/tasks';
import { Effect } from 'effect';

export type SupabaseCheckpointRpcClient = {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

export type SupabaseCheckpointRpcNames = {
  claim: string;
  load: string;
  renew: string;
  write: string;
  listRunnable: string;
};

const defaultNames: SupabaseCheckpointRpcNames = {
  claim: 'ontahi_claim_checkpoint',
  load: 'ontahi_load_checkpoint',
  renew: 'ontahi_renew_checkpoint',
  write: 'ontahi_write_checkpoint',
  listRunnable: 'ontahi_list_checkpoint_runs',
};

const lost: TaskFailure = {
  reason: 'task_worker_lease_lost',
  message: 'The worker no longer owns this run.',
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isRef = (value: unknown): value is TaskRunIdentity =>
  isObject(value) && typeof value.taskId === 'string' && typeof value.runId === 'string';

const statuses = new Set(['queued', 'running', 'waiting', 'completed', 'failed', 'cancelled']);

const invalidResponse: TaskFailure = {
  reason: 'task_run_store_failed',
  message: 'The PostgREST checkpoint RPC returned an invalid response.',
};

/** Call the host's transactional checkpoint RPCs using its existing PostgREST session. */
export const createSupabaseCheckpointPersistence = ({
  client,
  workerId,
  rpcNames,
}: {
  client: SupabaseCheckpointRpcClient;
  workerId: string;
  rpcNames?: Partial<SupabaseCheckpointRpcNames>;
}): CheckpointPersistence & {
  listRunnable(
    taskIds: readonly string[],
    limit: number,
  ): Effect.Effect<TaskRunIdentity[], TaskFailure>;
} => {
  if (!workerId.trim()) throw new TypeError('Supabase checkpoint worker ID must not be empty.');
  const names = { ...defaultNames, ...rpcNames };
  const rpc = (name: string, args: Record<string, unknown>) =>
    Effect.tryPromise({
      try: async () => {
        const { data, error } = await client.rpc(name, args);
        if (error) throw new Error(error.message);
        return data;
      },
      catch: cause => ({
        reason: 'task_run_store_failed',
        message: cause instanceof Error ? cause.message : String(cause),
      }),
    });
  const execution = (ref: TaskRunIdentity) => ({
    execution_id: JSON.stringify([ref.taskId, ref.runId]),
    worker_id: workerId,
  });
  const fencedRpc = (
    name: string,
    ref: TaskRunIdentity,
    lease: CheckpointLease,
    changes?: CheckpointChanges,
  ) => {
    const args = execution(ref);
    if (args.execution_id !== lease.id) return Effect.fail(lost);
    return rpc(name, {
      ...args,
      expected_epoch: lease.epoch,
      ...(changes ? { changes } : {}),
    });
  };
  const source = (value: unknown, ref: TaskRunIdentity) => {
    if (value === null) return Effect.fail(lost);
    if (
      !isObject(value) ||
      value.taskId !== ref.taskId ||
      value.runId !== ref.runId ||
      typeof value.status !== 'string' ||
      !statuses.has(value.status) ||
      typeof value.updatedAt !== 'string' ||
      !isObject(value.trigger) ||
      typeof value.trigger.cause !== 'string'
    )
      return Effect.fail(invalidResponse);
    return Effect.succeed({
      ...value,
      checkpoint: value.checkpoint ?? undefined,
    } as TaskRunSource);
  };
  return {
    claim: ref =>
      rpc(names.claim, execution(ref)).pipe(
        Effect.flatMap(value => {
          if (value === null) return Effect.succeed(undefined);
          if (!isObject(value)) return Effect.fail(invalidResponse);
          if (value.lease === null) return Effect.succeed({});
          return isObject(value.lease) &&
            value.lease.id === execution(ref).execution_id &&
            typeof value.lease.epoch === 'number' &&
            Number.isSafeInteger(value.lease.epoch) &&
            value.lease.epoch > 0
            ? Effect.succeed({ lease: { id: value.lease.id, epoch: value.lease.epoch } })
            : Effect.fail(invalidResponse);
        }),
      ),
    load: (ref, lease) =>
      fencedRpc(names.load, ref, lease).pipe(Effect.flatMap(value => source(value, ref))),
    renew: (ref, lease) =>
      fencedRpc(names.renew, ref, lease).pipe(
        Effect.flatMap(value => {
          if (value === null) return Effect.fail(lost);
          return isObject(value) && value.epoch === lease.epoch
            ? Effect.void
            : Effect.fail(invalidResponse);
        }),
      ),
    write: (ref, lease, changes) =>
      fencedRpc(names.write, ref, lease, changes).pipe(Effect.flatMap(value => source(value, ref))),
    listRunnable: (taskIds, limit) =>
      rpc(names.listRunnable, { task_ids: taskIds, page_size: limit }).pipe(
        Effect.flatMap(value =>
          Array.isArray(value) && value.every(isRef)
            ? Effect.succeed(value)
            : Effect.fail(invalidResponse),
        ),
      ),
  };
};
