import {
  field,
  mutateEntity,
  query,
  selection,
  type DataGraphDefaultStorage,
  type DataGraphExecutionRuntime,
  type DataGraphTransactionCapability,
  type EntityMutationCommandExecutionRuntime,
  type InferEntityRecord,
} from '@ontahi/core';
import {
  createInProcessTaskRuntime,
  entity,
  type AnyOntahiEntityDeclaration,
  type TaskConfig,
  type TaskDefinition,
  type TaskFailure,
  type TaskRunIdentity,
  type TaskRunSource,
  type TaskStorage,
} from '@ontahi/core/runtime/server';
import {
  applyTaskRunSourcePatch,
  createTaskStorageAdapter,
  deferredTaskRuntimeName,
  duplicateTaskRunFailure,
  missingTaskRunFailure,
  normalizeTaskTrigger,
  type TaskRuntimeHostOptions,
} from '@ontahi/core/runtime/server/tasks';
import { Effect, Schedule } from 'effect';

const Execution = entity({
  name: 'OntahiTaskExecution',
  exposure: 'server-only',
  fields: {
    id: field.id(),
    createdAt: field.datetime(),
    actorKind: field.nullable(field.string()),
    actorId: field.nullable(field.string()),
    subjectType: field.nullable(field.string()),
    subjectId: field.nullable(field.string()),
    status: field.enum(['queued', 'running', 'waiting', 'completed', 'failed', 'cancelled']),
    owner: field.nullable(field.string()),
    epoch: field.number(),
    revision: field.number(),
    leaseUntil: field.number(),
    timerDueAtMs: field.nullable(field.number()),
    source: field.json<TaskRunSource>(),
  },
});

type ExecutionRecord = InferEntityRecord<typeof Execution.fields>;
type WorkerLease = { id: string; epoch: number; settled: boolean; lock: Effect.Semaphore };
const mutations = mutateEntity(Execution);
const leaseLost: TaskFailure = {
  reason: 'task_worker_lease_lost',
  message: 'The worker no longer owns this run.',
};

const metadata = (source: TaskRunSource) => ({
  status: source.status,
  timerDueAtMs: source.status === 'waiting' ? (source.checkpoint?.timer?.dueAtMs ?? null) : null,
  actorKind: source.trigger.actor?.kind ?? null,
  actorId: source.trigger.actor?.id ?? null,
  subjectType: source.subject?.type ?? null,
  subjectId: source.subject?.id ?? null,
});

const byIdentity = (ref: TaskRunIdentity) =>
  selection(Execution, row => row.id.eq(JSON.stringify([ref.taskId, ref.runId])));

const canClaim = ({ checkpoint, runtime, status }: TaskRunSource, currentTime: number) => {
  if (
    runtime?.name !== deferredTaskRuntimeName ||
    !checkpoint ||
    checkpoint.interaction ||
    checkpoint.eventWait
  )
    return false;
  return checkpoint.timer
    ? status === 'waiting' && checkpoint.timer.dueAtMs <= currentTime
    : status === 'queued' || status === 'running';
};

const asTaskFailure = (cause: Error | TaskFailure): TaskFailure =>
  cause instanceof Error ? { reason: 'task_run_store_failed', message: cause.message } : cause;

const writeConflict: TaskFailure = {
  reason: 'task_run_write_conflict',
  message: 'Another host changed the Task run during the update.',
};

const runPersistence = async <A>(work: Effect.Effect<A, Error | TaskFailure>) => {
  const result = await Effect.runPromise(Effect.either(work));
  if (result._tag === 'Left') throw asTaskFailure(result.left);
  return result.right;
};

type GraphRuntime = DataGraphExecutionRuntime<Error> & EntityMutationCommandExecutionRuntime<Error>;
type GraphStorage = DataGraphDefaultStorage<
  GraphRuntime & DataGraphTransactionCapability<GraphRuntime, Error>
>;

const read = (graph: GraphRuntime, ref: TaskRunIdentity) =>
  graph.get(query(Execution).where(byIdentity(ref)), undefined);

export const readEntityTaskLease = (
  binding: Pick<EntityTaskBinding<GraphStorage>, 'storage' | 'entity'>,
  ref: TaskRunIdentity,
): Effect.Effect<
  {
    owner: string | null;
    epoch: number;
    leaseUntil: number;
    status: TaskRunSource['status'];
  } | null,
  Error
> =>
  binding.storage.createRuntime().get(
    query(binding.entity as typeof Execution).where(row =>
      row.id.eq(JSON.stringify([ref.taskId, ref.runId])),
    ),
    undefined,
  );

export type EntityTaskBinding<TStorage extends GraphStorage> = {
  storage: TStorage;
  entity: AnyOntahiEntityDeclaration & { name: 'OntahiTaskExecution' };
  tasks: TaskConfig & { storage: TaskStorage };
  runCheckpoint: (ref: TaskRunIdentity) => Effect.Effect<boolean, TaskFailure>;
  runNextCheckpoint: () => Effect.Effect<TaskRunIdentity | undefined, TaskFailure>;
  runWorker: (options?: { pollIntervalMs?: number }) => Effect.Effect<never, TaskFailure>;
};

/** SQL adapter for explicit checkpoints, driven by known run identity. */
export const createEntityTasks = <TStorage extends GraphStorage>({
  storage,
  leaseMs = 3_000,
  now = Date.now,
  isDuplicateRun = () => false,
  isTransientConflict = () => false,
}: {
  storage: TStorage;
  leaseMs?: number;
  now?: () => number;
  isDuplicateRun?: (error: Error) => boolean;
  isTransientConflict?: (error: Error) => boolean;
}): EntityTaskBinding<TStorage> => {
  if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0)
    throw new RangeError('Task lease duration must be a positive integer.');
  const owner = globalThis.crypto.randomUUID();
  const definitions = new Map<string, TaskDefinition<any, any>>();
  let createExecutionContext: TaskRuntimeHostOptions['createExecutionContext'];

  const ownsLease = (record: ExecutionRecord, lease: WorkerLease, currentTime: number) =>
    record.id === lease.id &&
    record.owner === owner &&
    record.epoch === lease.epoch &&
    record.leaseUntil > currentTime;

  const retryStorageConflict = <A>(work: Effect.Effect<A, Error | TaskFailure>) =>
    Effect.retry(work, {
      schedule: Schedule.spaced(5).pipe(Schedule.intersect(Schedule.recurs(8))),
      while: error =>
        error === writeConflict || (error instanceof Error && isTransientConflict(error)),
    });

  const makeTaskStorage = (lease?: WorkerLease) => {
    const list = (target: ReturnType<typeof byIdentity> | undefined, limit: number) =>
      runPersistence(
        storage.createRuntime().run(
          (target ? query(Execution).where(target) : query(Execution))
            .orderBy(row => row.createdAt.desc())
            .orderBy(row => row.id.asc())
            .limit(limit),
          undefined,
        ),
      ).then(records => records.map(row => row.source));

    const patch = (
      ref: TaskRunIdentity,
      changes: (record: ExecutionRecord) => Partial<TaskRunSource> | undefined,
    ) => {
      const write = storage
        .createRuntime()
        .transaction(graph =>
          Effect.gen(function* () {
            const record = yield* read(graph, ref);
            if (!record) return yield* Effect.fail(missingTaskRunFailure(ref));
            const currentTime = now();
            if (lease && !ownsLease(record, lease, currentTime))
              return yield* Effect.fail(leaseLost);
            // A control-plane write must not replace an active worker's checkpoint.
            if (!lease && record.leaseUntil > currentTime) return undefined;
            const proposed = changes(record);
            if (!proposed) return undefined;
            const source = applyTaskRunSourcePatch(
              record.source,
              proposed,
              new Date(currentTime).toISOString(),
            );
            // A second writer can change the row after the read in a READ COMMITTED transaction.
            const parked = source.status !== 'running';
            const delta = yield* graph.runEntityMutationCommand(
              mutations.updateSelection(
                byIdentity(ref)
                  .and(row => row.revision.eq(record.revision))
                  .toAst(),
                {
                  ...metadata(source),
                  source,
                  revision: record.revision + 1,
                  ...(parked ? { owner: null, leaseUntil: 0 } : {}),
                },
              ),
            );
            if (!delta.updated.length) return yield* Effect.fail(writeConflict);
            return source;
          }),
        )
        .pipe(retryStorageConflict);

      if (!lease) return runPersistence(write);
      return runPersistence(
        lease.lock.withPermits(1)(
          write.pipe(
            Effect.tap(source =>
              Effect.sync(() => {
                if (source && source.status !== 'running') lease.settled = true;
              }),
            ),
          ),
        ),
      );
    };

    return createTaskStorageAdapter({
      create: input =>
        runPersistence(
          storage
            .createRuntime()
            .transaction(graph =>
              Effect.gen(function* () {
                if (yield* read(graph, input))
                  return yield* Effect.fail(duplicateTaskRunFailure(input));
                const createdAt = new Date(now()).toISOString();
                const source: TaskRunSource = {
                  ...input,
                  input: input.input,
                  status: 'queued',
                  trigger: normalizeTaskTrigger(input.trigger),
                  createdAt,
                  updatedAt: createdAt,
                };
                yield* graph.runEntityMutationCommand(
                  mutations.create({
                    id: JSON.stringify([input.taskId, input.runId]),
                    ...metadata(source),
                    createdAt,
                    owner: null,
                    epoch: 0,
                    revision: 0,
                    leaseUntil: 0,
                    source,
                  }),
                );
                return source;
              }),
            )
            .pipe(
              retryStorageConflict,
              Effect.mapError(error =>
                error instanceof Error && isDuplicateRun(error)
                  ? duplicateTaskRunFailure(input)
                  : error,
              ),
            ),
        ),
      load: async ref => {
        const record = await runPersistence(
          read(storage.createRuntime(), ref).pipe(retryStorageConflict),
        );
        if (!record) throw missingTaskRunFailure(ref);
        return record.source;
      },
      update: async (ref, changes) => {
        const source = await patch(ref, () => changes);
        if (!source) throw leaseLost;
        return source;
      },
      claim: (ref, kind, waitId, checkpoint) =>
        patch(ref, ({ source }) =>
          source.status === 'waiting' && source.checkpoint?.[kind]?.id === waitId
            ? { status: 'running', checkpoint }
            : undefined,
        ),
      cancelEvent: (ref, waitId, status, error) =>
        patch(ref, ({ source }) =>
          source.status === 'waiting' && source.checkpoint?.eventWait?.id === waitId
            ? { status, error, checkpoint: undefined, completedAt: new Date(now()).toISOString() }
            : undefined,
        ),
      listRecent: limit => list(undefined, limit),
      listRecentForActor: (actor, limit) => {
        const { id } = actor;
        const target = selection(Execution, row => row.actorKind.eq(actor.kind));
        return list(id === undefined ? target : target.and(row => row.actorId.eq(id)), limit);
      },
      listBySubject: ({ subject, statuses, limit }) => {
        const target = selection(Execution, row => row.subjectType.eq(subject.type)).and(row =>
          row.subjectId.eq(subject.id),
        );
        return list(statuses?.length ? target.and(row => row.status.in(statuses)) : target, limit);
      },
    });
  };

  const control = makeTaskStorage();
  const tasks = {
    storage: control,
    executor: {
      createRuntime: (_, options) => {
        createExecutionContext = options?.createExecutionContext;
        const runtime = createInProcessTaskRuntime({
          storage: control,
          deferExplicitExecution: true,
          createExecutionContext,
        });
        return {
          ...runtime,
          register: task => {
            definitions.set(task.id, task);
            runtime.register?.(task);
          },
        };
      },
    },
  } satisfies TaskConfig;

  const keepLease = (ref: TaskRunIdentity, lease: WorkerLease) =>
    Effect.gen(function* () {
      const interval = Math.min(2_147_483_647, Math.max(1, Math.floor(leaseMs / 3)));
      while (true) {
        yield* Effect.sleep(interval);
        const active = yield* lease.lock.withPermits(1)(
          Effect.suspend(() => {
            if (lease.settled) return Effect.succeed(false);
            return storage
              .createRuntime()
              .transaction(graph =>
                Effect.gen(function* () {
                  const record = yield* read(graph, ref);
                  const currentTime = now();
                  if (!record || !ownsLease(record, lease, currentTime))
                    return yield* Effect.fail(leaseLost);
                  const delta = yield* graph.runEntityMutationCommand(
                    mutations.updateSelection(
                      byIdentity(ref)
                        .and(row => row.revision.eq(record.revision))
                        .and(row => row.owner.eq(owner))
                        .and(row => row.epoch.eq(lease.epoch))
                        .and(row => row.leaseUntil.gt(currentTime))
                        .toAst(),
                      {
                        leaseUntil: Math.max(record.leaseUntil, currentTime + leaseMs),
                        revision: record.revision + 1,
                      },
                    ),
                  );
                  if (!delta.updated.length) return yield* Effect.fail(writeConflict);
                  return true;
                }),
              )
              .pipe(retryStorageConflict, Effect.mapError(asTaskFailure), Effect.uninterruptible);
          }),
        );
        // A parked or completed checkpoint has already released the lease.
        if (!active) return yield* Effect.never;
      }
    });

  const driveCheckpoint = (ref: TaskRunIdentity, renew: boolean) =>
    Effect.gen(function* () {
      const task = definitions.get(ref.taskId);
      if (!task?.execution) return false;
      const lease = yield* storage
        .createRuntime()
        .transaction(graph =>
          Effect.gen(function* () {
            const record = yield* read(graph, ref);
            const currentTime = now();
            if (!record || record.leaseUntil > currentTime || !canClaim(record.source, currentTime))
              return undefined;
            const epoch = record.epoch + 1;
            const checkpoint = record.source.checkpoint;
            const timer = checkpoint?.timer;
            // Consume the timer and acquire its continuation in the same write.
            const source =
              checkpoint && timer
                ? applyTaskRunSourcePatch(
                    record.source,
                    {
                      status: 'running',
                      checkpoint: {
                        ...checkpoint,
                        version: 1,
                        state: checkpoint.state,
                        timer: undefined,
                        timerResume: true,
                      },
                    },
                    new Date(currentTime).toISOString(),
                  )
                : record.source;
            const delta = yield* graph.runEntityMutationCommand(
              mutations.updateSelection(
                byIdentity(ref)
                  .and(row => row.revision.eq(record.revision))
                  .and(row => row.leaseUntil.lte(currentTime))
                  .toAst(),
                {
                  owner,
                  epoch,
                  revision: record.revision + 1,
                  leaseUntil: currentTime + leaseMs,
                  ...(timer ? { source, ...metadata(source) } : {}),
                },
              ),
            );
            return delta.updated.length ? { id: record.id, epoch } : undefined;
          }),
        )
        .pipe(retryStorageConflict, Effect.mapError(asTaskFailure));
      if (!lease) return false;
      const attempt = { ...lease, settled: false, lock: yield* Effect.makeSemaphore(1) };
      const worker = createInProcessTaskRuntime({
        storage: makeTaskStorage(attempt),
        deferExplicitExecution: true,
        supportsDurableTimers: true,
        createExecutionContext,
      });
      worker.register?.(task);
      const execution = worker.runCheckpoint(ref);
      return yield* renew ? Effect.raceFirst(execution, keepLease(ref, attempt)) : execution;
    });

  const driveNextCheckpoint = (renew: boolean) =>
    Effect.gen(function* () {
      if (!definitions.size) return undefined;
      const cutoff = now();
      const dueTimers = selection(Execution, row => row.status.eq('waiting')).and(row =>
        row.timerDueAtMs.lte(cutoff),
      );
      const eligible = selection(Execution, row => row.status.in(['queued', 'running']))
        .or(dueTimers)
        .and(row => row.leaseUntil.lte(cutoff))
        .and(row => row.createdAt.lte(new Date(cutoff).toISOString()));
      const pageSize = 32;
      let cursor: Pick<ExecutionRecord, 'createdAt' | 'id'> | undefined;
      while (true) {
        const after = cursor;
        const target = after
          ? eligible.and(
              selection(Execution, row => row.createdAt.gt(after.createdAt)).or(
                selection(Execution, row => row.createdAt.eq(after.createdAt)).and(row =>
                  row.id.gt(after.id),
                ),
              ),
            )
          : eligible;
        const candidates = yield* storage
          .createRuntime()
          .run(
            query(Execution)
              .where(target)
              .orderBy(row => row.createdAt.asc())
              .orderBy(row => row.id.asc())
              .limit(pageSize),
            undefined,
          )
          .pipe(retryStorageConflict, Effect.mapError(asTaskFailure));
        for (const { source } of candidates) {
          if (!canClaim(source, cutoff)) continue;
          const ref = { taskId: source.taskId, runId: source.runId };
          if (yield* driveCheckpoint(ref, renew)) return ref;
        }
        if (candidates.length < pageSize) return undefined;
        cursor = candidates[candidates.length - 1];
      }
    });

  const runWorker = ({ pollIntervalMs = 1_000 } = {}) =>
    Effect.gen(function* () {
      if (
        !Number.isSafeInteger(pollIntervalMs) ||
        pollIntervalMs <= 0 ||
        pollIntervalMs > 2_147_483_647
      )
        return yield* Effect.fail({
          reason: 'task_worker_invalid_poll_interval',
          message: 'Task worker poll interval must be between 1 and 2147483647 milliseconds.',
        } satisfies TaskFailure);
      while (true) {
        const ref = yield* driveNextCheckpoint(true).pipe(
          Effect.catchAll(error =>
            error.reason === leaseLost.reason ? Effect.succeed(undefined) : Effect.fail(error),
          ),
        );
        if (!ref) yield* Effect.sleep(pollIntervalMs);
      }
    });

  return {
    storage,
    entity: Execution,
    tasks,
    runCheckpoint: ref => driveCheckpoint(ref, false),
    runNextCheckpoint: () => driveNextCheckpoint(false),
    runWorker,
  };
};
