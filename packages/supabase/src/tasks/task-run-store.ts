import {
  applyTaskRunSourcePatch,
  createTaskStorageAdapter,
  duplicateTaskRunFailure,
  missingTaskRunFailure,
  normalizeTaskTrigger,
  type TaskActor,
  type TaskExecutionCheckpoint,
  type TaskRunCreateInput,
  type TaskRunIdentity,
  type TaskRunSource,
  type TaskSnapshot,
  type TaskStatus,
} from '@ontahi/core/runtime/server/tasks';

type SupabaseErrorLike = {
  code?: string;
  message: string;
};

type SupabaseQueryResult<TData> = {
  data: TData | null;
  error: SupabaseErrorLike | null;
};

type SupabaseQuery<TData> = PromiseLike<SupabaseQueryResult<TData>>;

export type SupabaseTaskStorageClient = {
  from(tableName: string): {
    insert(row: Record<string, unknown>): {
      select(columns?: string): {
        single(): SupabaseQuery<TaskRunRow>;
      };
    };
    select(columns?: string): SupabaseTaskRunSelectQuery;
    update(row: Record<string, unknown>): SupabaseTaskRunMutationQuery;
  };
  rpc?(
    functionName: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data?: unknown; error?: SupabaseErrorLike | null }>;
};

type SupabaseTaskRunSelectQuery = {
  eq(column: string, value: unknown): SupabaseTaskRunSelectQuery;
  in(column: string, values: readonly unknown[]): SupabaseTaskRunSelectQuery;
  maybeSingle(): SupabaseQuery<TaskRunRow>;
  order(column: string, options: { ascending: boolean }): SupabaseTaskRunSelectQuery;
  limit(value: number): SupabaseQuery<TaskRunRow[]>;
};

type SupabaseTaskRunMutationQuery = {
  eq(column: string, value: unknown): SupabaseTaskRunMutationQuery;
  select(columns?: string): {
    single(): SupabaseQuery<TaskRunRow>;
    maybeSingle(): SupabaseQuery<TaskRunRow>;
  };
};

type TaskRunRow = {
  task_id: string;
  run_id: string;
  status: TaskStatus;
  input: unknown | null;
  trigger: TaskRunSource['trigger'];
  subject: TaskRunSource['subject'] | null;
  runtime: TaskRunSource['runtime'] | null;
  progress: TaskRunSource['progress'] | null;
  checkpoint: TaskRunSource['checkpoint'] | null;
  result: unknown | null;
  execution_metadata?: TaskRunSource['executionMetadata'] | null;
  error: TaskRunSource['error'] | null;
  created_at: string;
  started_at: string | null;
  updated_at: string;
  completed_at: string | null;
};

export type CreateSupabaseTaskStorageOptions = {
  client: SupabaseTaskStorageClient;
  tableName?: string;
  claimRpcName?: string;
  now?: () => string;
};

const DEFAULT_TABLE_NAME = 'task_runs';
const DEFAULT_CLAIM_RPC_NAME = 'ontahi_claim_task_run';

const taskRunColumns = [
  'task_id',
  'run_id',
  'status',
  'input',
  'trigger',
  'subject',
  'runtime',
  'progress',
  'checkpoint',
  'result',
  'execution_metadata',
  'error',
  'created_at',
  'started_at',
  'updated_at',
  'completed_at',
] satisfies (keyof TaskRunRow)[];

/** Verify the Task Runs projection through the host's PostgREST client without loading rows. */
export const verifySupabaseTaskRunSchema = async ({
  client,
  tableName = DEFAULT_TABLE_NAME,
}: Pick<CreateSupabaseTaskStorageOptions, 'client' | 'tableName'>): Promise<void> => {
  const { error } = await client.from(tableName).select(taskRunColumns.join(',')).limit(0);
  if (error) {
    const code = error.code ? ` (${error.code})` : '';
    throw Object.assign(
      new Error(
        `Cannot read Supabase Task Runs schema for "${tableName}"${code}: ${error.message}`,
      ),
      { cause: error },
    );
  }
};

const defaultNow = () => new Date().toISOString();

const toPersistenceFailure = (message: string, error: SupabaseErrorLike | null) => ({
  reason: 'task_run_store_failed',
  message,
  ...{
    ...(error?.code ? { code: error.code } : {}),
    ...(error?.message ? { cause: error.message } : {}),
  },
});

const fromRow = (row: TaskRunRow): TaskRunSource => ({
  taskId: row.task_id,
  runId: row.run_id,
  status: row.status,
  input: row.input ?? undefined,
  trigger: normalizeTaskTrigger(row.trigger ?? undefined),
  subject: row.subject ?? undefined,
  runtime: row.runtime ?? undefined,
  progress: row.progress ?? undefined,
  checkpoint: row.checkpoint ?? undefined,
  result: row.result ?? undefined,
  executionMetadata: row.execution_metadata ?? undefined,
  error: row.error ?? undefined,
  createdAt: row.created_at,
  startedAt: row.started_at ?? undefined,
  updatedAt: row.updated_at,
  completedAt: row.completed_at ?? undefined,
});

const toCreateRow = (input: TaskRunCreateInput, now: string): Record<string, unknown> => ({
  task_id: input.taskId,
  run_id: input.runId,
  status: 'queued',
  input: input.input ?? null,
  trigger: normalizeTaskTrigger(input.trigger),
  subject: input.subject ?? null,
  runtime: input.runtime ?? null,
  checkpoint: null,
  created_at: now,
  updated_at: now,
});

const toPatchRow = (
  current: TaskRunSource,
  patch: Partial<TaskRunSource>,
  now: string,
): Record<string, unknown> => {
  const next = applyTaskRunSourcePatch(current, patch, patch.updatedAt ?? now);
  return {
    status: next.status,
    input: next.input ?? null,
    trigger: next.trigger,
    subject: next.subject ?? null,
    runtime: next.runtime ?? null,
    progress: next.progress ?? null,
    checkpoint: next.checkpoint ?? null,
    result: next.result ?? null,
    ...('executionMetadata' in patch || current.executionMetadata
      ? {
          execution_metadata: next.executionMetadata ?? null,
        }
      : {}),
    error: next.error ?? null,
    started_at: next.startedAt ?? null,
    updated_at: next.updatedAt,
    completed_at: next.completedAt ?? null,
  };
};

const keyFilters = <TQuery extends { eq(column: string, value: unknown): TQuery }>(
  query: TQuery,
  ref: TaskRunIdentity,
) => query.eq('task_id', ref.taskId).eq('run_id', ref.runId);

const actorFilters = <TQuery extends { eq(column: string, value: unknown): TQuery }>(
  query: TQuery,
  actor: TaskActor,
) => {
  const byKind = query.eq('trigger->actor->>kind', actor.kind);
  return actor.id === undefined ? byKind : byKind.eq('trigger->actor->>id', actor.id);
};

const subjectFilters = <TQuery extends { eq(column: string, value: unknown): TQuery }>(
  query: TQuery,
  subject: NonNullable<TaskRunSource['subject']>,
) => query.eq('subject->>type', subject.type).eq('subject->>id', subject.id);

export const createSupabaseTaskStorage = ({
  client,
  tableName = DEFAULT_TABLE_NAME,
  claimRpcName = DEFAULT_CLAIM_RPC_NAME,
  now = defaultNow,
}: CreateSupabaseTaskStorageOptions) => {
  const rpc = client.rpc?.bind(client);
  if (!rpc) {
    throw new TypeError('Supabase Task Storage requires a client with RPC support.');
  }

  const loadRow = async (ref: TaskRunIdentity) => {
    const result = await keyFilters(client.from(tableName).select('*'), ref).maybeSingle();

    if (result.error) {
      throw toPersistenceFailure('Failed to load task run.', result.error);
    }

    if (!result.data) {
      throw missingTaskRunFailure(ref);
    }

    return result.data;
  };

  const updateFromPatch = async (ref: TaskRunIdentity, patch: Partial<TaskRunSource>) => {
    const current = fromRow(await loadRow(ref));
    const result = await keyFilters(
      client.from(tableName).update(toPatchRow(current, patch, now())),
      ref,
    )
      .select('*')
      .single();

    if (result.error) {
      throw toPersistenceFailure('Failed to update task run.', result.error);
    }

    if (!result.data) {
      throw missingTaskRunFailure(ref);
    }

    return fromRow(result.data);
  };

  const claim = async (
    ref: TaskRunIdentity,
    kind: 'interaction' | 'eventWait',
    waitId: string,
    checkpoint: TaskExecutionCheckpoint,
  ) => {
    const result = await rpc(claimRpcName, {
      command: {
        version: 1,
        action: kind === 'interaction' ? 'claim-interaction' : 'claim-event',
        taskId: ref.taskId,
        runId: ref.runId,
        waitId,
        checkpoint,
        updatedAt: now(),
      },
    });

    if (result.error) {
      throw toPersistenceFailure(
        kind === 'interaction'
          ? 'Failed to claim task interaction.'
          : 'Failed to claim task Event wait.',
        result.error,
      );
    }

    return result.data ? fromRow(result.data as TaskRunRow) : undefined;
  };

  const cancelEvent = async (
    ref: TaskRunIdentity,
    waitId: string,
    status: 'cancelled' | 'failed',
    error?: NonNullable<TaskSnapshot['error']>,
  ) => {
    const result = await rpc(claimRpcName, {
      command: {
        version: 1,
        action: 'cancel-event',
        taskId: ref.taskId,
        runId: ref.runId,
        waitId,
        status,
        error: error ?? null,
        updatedAt: now(),
      },
    });
    if (result.error) throw toPersistenceFailure('Failed to cancel task Event wait.', result.error);
    return result.data ? fromRow(result.data as TaskRunRow) : undefined;
  };

  return createTaskStorageAdapter({
    create: async input => {
      const result = await client
        .from(tableName)
        .insert(toCreateRow(input, now()))
        .select('*')
        .single();
      if (result.error?.code === '23505') throw duplicateTaskRunFailure(input);
      if (result.error) throw toPersistenceFailure('Failed to create task run.', result.error);
      if (!result.data) {
        throw toPersistenceFailure('Failed to create task run.', {
          message: 'Supabase did not return the inserted task run.',
        });
      }
      return fromRow(result.data);
    },
    update: updateFromPatch,
    claim,
    cancelEvent,
    load: async ref => fromRow(await loadRow(ref)),
    listRecent: async limit => {
      const result = await client
        .from(tableName)
        .select('*')
        .order('created_at', { ascending: false })
        .limit(limit);
      if (result.error) throw toPersistenceFailure('Failed to list task runs.', result.error);
      return (result.data ?? []).map(fromRow);
    },
    listRecentForActor: async (actor, limit) => {
      const result = await actorFilters(client.from(tableName).select('*'), actor)
        .order('created_at', { ascending: false })
        .limit(limit);
      if (result.error) {
        throw toPersistenceFailure('Failed to list task runs for actor.', result.error);
      }
      return (result.data ?? []).map(fromRow);
    },
    listBySubject: async ({ subject, statuses, limit }) => {
      const query = subjectFilters(client.from(tableName).select('*'), subject);
      const filtered = statuses ? query.in('status', statuses) : query;
      const result = await filtered.order('created_at', { ascending: false }).limit(limit);
      if (result.error) {
        throw toPersistenceFailure('Failed to list task runs by subject.', result.error);
      }
      return (result.data ?? []).map(fromRow);
    },
  });
};
