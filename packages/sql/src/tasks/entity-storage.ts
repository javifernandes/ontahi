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
  type EventRuntime,
  type TaskConfig,
  type TaskDefinition,
  type TaskFailure,
  type TaskRunCreateInput,
  type TaskRunIdentity,
  type TaskRunSource,
  type TaskStartAdmission,
  type TaskSnapshot,
  type TaskStorage,
} from '@ontahi/core/runtime/server';
import {
  applyTaskRunSourcePatch,
  createTaskStorageAdapter,
  deferredTaskRuntimeName,
  duplicateTaskRunFailure,
  missingTaskRunFailure,
  normalizeTaskTrigger,
  pollTaskEventWait,
  projectTaskSnapshot,
  toTaskFailure,
  type TaskRuntimeHostOptions,
} from '@ontahi/core/runtime/server/tasks';
import { Effect, Schedule, Stream } from 'effect';

import type { CheckpointLease, CheckpointPersistence } from './checkpoint-persistence.js';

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
    observationSequence: field.number(),
    leaseUntil: field.number(),
    timerDueAtMs: field.nullable(field.number()),
    source: field.json<TaskRunSource>(),
  },
});

const Admission = entity({
  name: 'OntahiTaskExecutionAdmission',
  exposure: 'server-only',
  fields: {
    id: field.id(),
    runId: field.string(),
    revision: field.number(),
  },
});
const admissions = mutateEntity(Admission);

const Observation = entity({
  name: 'OntahiTaskExecutionObservation',
  exposure: 'server-only',
  fields: {
    id: field.id(),
    executionId: field.string(),
    sequence: field.number(),
    snapshot: field.json<TaskSnapshot>(),
  },
});
const observations = mutateEntity(Observation);
const observationRetention = 256;

const observationsFor = (executionId: string) =>
  selection(Observation, row => row.executionId.eq(executionId));

const appendObservation = (graph: GraphRuntime, record: ExecutionRecord, source: TaskRunSource) =>
  Effect.gen(function* () {
    const sequence = record.observationSequence + 1;
    yield* graph.runEntityMutationCommand(
      observations.create({
        id: JSON.stringify([record.id, sequence]),
        executionId: record.id,
        sequence,
        snapshot: projectTaskSnapshot(source),
      }),
    );
    if (sequence > observationRetention) {
      yield* graph.runEntityMutationCommand(
        observations.deleteSelection(
          observationsFor(record.id)
            .and(row => row.sequence.lte(sequence - observationRetention))
            .toAst(),
        ),
      );
    }
  });

const canReuseAdmission = (source: TaskRunSource, policy: TaskStartAdmission['policy']) =>
  source.status === 'queued' ||
  source.status === 'running' ||
  source.status === 'waiting' ||
  ((source.status === 'failed' || source.status === 'cancelled') &&
    source.error?.code === 'task_effect_outcome_ambiguous') ||
  (policy === 'skip-if-completed' && source.status === 'completed');

type ExecutionRecord = InferEntityRecord<typeof Execution.fields>;
type WorkerLease = CheckpointLease & { settled: boolean; lock: Effect.Semaphore };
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

const canClaim = (
  { checkpoint, runtime, status }: TaskRunSource,
  currentTime: number,
  events = false,
) => {
  if (runtime?.name !== deferredTaskRuntimeName || !checkpoint || checkpoint.interaction)
    return false;
  if (checkpoint.eventWait) return events && status === 'waiting';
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
  eventRuntime?: EventRuntime;
  /** Experimental persistence boundary used by the checkpoint worker. */
  checkpointPersistence: CheckpointPersistence;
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
  retainedEvents,
}: {
  storage: TStorage;
  leaseMs?: number;
  now?: () => number;
  isDuplicateRun?: (error: Error) => boolean;
  isTransientConflict?: (error: Error) => boolean;
  retainedEvents?: {
    runtime: EventRuntime;
    transaction: <A>(
      work: (graph: GraphRuntime, events: EventRuntime) => Effect.Effect<A, Error | TaskFailure>,
    ) => Effect.Effect<A, Error | TaskFailure>;
  };
}): EntityTaskBinding<TStorage> => {
  if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0)
    throw new RangeError('Task lease duration must be a positive integer.');
  const owner = globalThis.crypto.randomUUID();
  const definitions = new Map<string, TaskDefinition<any, any>>();
  let createExecutionContext: TaskRuntimeHostOptions['createExecutionContext'];
  let eventHost: TaskRuntimeHostOptions['events'];

  const matchesLease = (record: ExecutionRecord, lease: CheckpointLease) =>
    record.id === lease.id && record.owner === owner && record.epoch === lease.epoch;

  const ownsLease = (record: ExecutionRecord, lease: CheckpointLease, currentTime: number) =>
    matchesLease(record, lease) && record.leaseUntil > currentTime;

  const retryStorageConflict = <A>(work: Effect.Effect<A, Error | TaskFailure>) =>
    Effect.retry(work, {
      schedule: Schedule.spaced(5).pipe(Schedule.intersect(Schedule.recurs(8))),
      while: error =>
        error === writeConflict || (error instanceof Error && isTransientConflict(error)),
    });

  const observeSnapshots = (ref: TaskRunIdentity) =>
    Stream.unwrap(
      read(storage.createRuntime(), ref).pipe(
        retryStorageConflict,
        Effect.flatMap(record =>
          record ? Effect.succeed(record) : Effect.fail(missingTaskRunFailure(ref)),
        ),
        Effect.mapError(asTaskFailure),
        Effect.map(record => {
          // The baseline and sequence come from the same committed row.
          let cursor = record.observationSequence;
          const updates = Effect.gen(function* () {
            const rows = yield* storage
              .createRuntime()
              .run(
                query(Observation)
                  .where(observationsFor(record.id).and(row => row.sequence.gt(cursor)))
                  .orderBy(row => row.sequence.asc())
                  .limit(64),
                undefined,
              )
              .pipe(retryStorageConflict, Effect.mapError(asTaskFailure));
            if (!rows.length) {
              yield* Effect.sleep(100);
              return [];
            }
            if (rows[0].sequence !== cursor + 1)
              return yield* Effect.fail({
                reason: 'task_observation_history_unavailable',
                message: 'The observation cursor fell behind the retained Task snapshots.',
              } satisfies TaskFailure);
            cursor = rows[rows.length - 1].sequence;
            return rows.map(row => row.snapshot);
          });
          return Stream.concat(
            Stream.succeed(projectTaskSnapshot(record.source)),
            Stream.repeatEffect(updates).pipe(Stream.flatMap(rows => Stream.fromIterable(rows))),
          );
        }),
      ),
    );

  const patchOn = (
    graph: GraphRuntime,
    ref: TaskRunIdentity,
    changes: (record: ExecutionRecord) => Partial<TaskRunSource> | undefined,
    lease?: CheckpointLease,
    heldByTransaction = false,
  ) =>
    Effect.gen(function* () {
      const record = yield* read(graph, ref);
      if (!record) return yield* Effect.fail(missingTaskRunFailure(ref));
      const currentTime = now();
      if (
        lease &&
        !(heldByTransaction ? matchesLease(record, lease) : ownsLease(record, lease, currentTime))
      )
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
            observationSequence: record.observationSequence + 1,
            ...(parked ? { owner: null, leaseUntil: 0 } : {}),
          },
        ),
      );
      if (!delta.updated.length) return yield* Effect.fail(writeConflict);
      yield* appendObservation(graph, record, source);
      return source;
    });

  const createOn = (graph: GraphRuntime, input: TaskRunCreateInput) =>
    Effect.gen(function* () {
      if (yield* read(graph, input)) return yield* Effect.fail(duplicateTaskRunFailure(input));
      const createdAt = new Date(now()).toISOString();
      const source: TaskRunSource = {
        ...input,
        input: input.input,
        status: 'queued',
        trigger: normalizeTaskTrigger(input.trigger),
        createdAt,
        updatedAt: createdAt,
      };
      yield* graph
        .runEntityMutationCommand(
          mutations.create({
            id: JSON.stringify([input.taskId, input.runId]),
            ...metadata(source),
            createdAt,
            owner: null,
            epoch: 0,
            revision: 0,
            observationSequence: 0,
            leaseUntil: 0,
            source,
          }),
        )
        .pipe(
          Effect.mapError(error =>
            isDuplicateRun(error) ? duplicateTaskRunFailure(input) : error,
          ),
        );
      return source;
    });

  const admitOn = (graph: GraphRuntime, input: TaskRunCreateInput, admission: TaskStartAdmission) =>
    Effect.gen(function* () {
      const id = JSON.stringify([input.taskId, admission.policy, admission.key]);
      const target = selection(Admission, row => row.id.eq(id));
      const previous = yield* graph.get(query(Admission).where(target), undefined);
      if (previous) {
        const record = yield* read(graph, { taskId: input.taskId, runId: previous.runId });
        if (record && canReuseAdmission(record.source, admission.policy))
          return { source: record.source, created: false };
        const delta = yield* graph.runEntityMutationCommand(
          admissions.updateSelection(
            target.and(row => row.revision.eq(previous.revision)).toAst(),
            { runId: input.runId, revision: previous.revision + 1 },
          ),
        );
        if (!delta.updated.length) return yield* Effect.fail(writeConflict);
      } else {
        yield* graph
          .runEntityMutationCommand(admissions.create({ id, runId: input.runId, revision: 0 }))
          .pipe(Effect.mapError(error => (isDuplicateRun(error) ? writeConflict : error)));
      }
      // If creating the run fails, the admission change rolls back with it.
      const source = yield* createOn(graph, input);
      return { source, created: true };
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
        .transaction(graph => patchOn(graph, ref, changes, lease))
        .pipe(retryStorageConflict);
      return runPersistence(
        lease
          ? lease.lock.withPermits(1)(
              write.pipe(
                Effect.tap(source =>
                  Effect.sync(() => {
                    if (source && source.status !== 'running') lease.settled = true;
                  }),
                ),
              ),
            )
          : write,
      );
    };

    const adapter = createTaskStorageAdapter({
      create: input =>
        runPersistence(
          storage
            .createRuntime()
            .transaction(graph => createOn(graph, input))
            .pipe(retryStorageConflict),
        ),
      admit: (input, admission) =>
        runPersistence(
          storage
            .createRuntime()
            .transaction(graph => admitOn(graph, input, admission))
            .pipe(retryStorageConflict),
        ),
      load: async ref => {
        const record = await runPersistence(
          read(storage.createRuntime(), ref).pipe(retryStorageConflict),
        );
        if (!record) throw missingTaskRunFailure(ref);
        if (lease && !ownsLease(record, lease, now())) throw leaseLost;
        return record.source;
      },
      update: async (ref, changes) => {
        if (lease) {
          return runPersistence(
            lease.lock.withPermits(1)(
              checkpointPersistence
                .write(ref, lease, {
                  ...changes,
                  ...('checkpoint' in changes ? { checkpoint: changes.checkpoint ?? null } : {}),
                })
                .pipe(
                  Effect.tap(source =>
                    Effect.sync(() => {
                      if (source.status !== 'running') lease.settled = true;
                    }),
                  ),
                ),
            ),
          );
        }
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
    return { ...adapter, observeSnapshots };
  };

  const control = makeTaskStorage();
  const tasks = {
    storage: control,
    executor: {
      createRuntime: (_, options) => {
        createExecutionContext = options?.createExecutionContext;
        eventHost =
          retainedEvents && options?.events
            ? { runtime: retainedEvents.runtime, declarations: options.events.declarations }
            : undefined;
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
            return checkpointPersistence.renew(ref, lease).pipe(Effect.as(true));
          }),
        );
        // A parked or completed checkpoint has already released the lease.
        if (!active) return yield* Effect.never;
      }
    });

  const acquire = (graph: GraphRuntime, ref: TaskRunIdentity, events?: EventRuntime) =>
    Effect.gen(function* () {
      const record = yield* read(graph, ref);
      const currentTime = now();
      if (
        !record ||
        record.leaseUntil > currentTime ||
        !canClaim(record.source, currentTime, Boolean(events))
      )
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
            ...(timer
              ? { source, ...metadata(source), observationSequence: record.observationSequence + 1 }
              : {}),
          },
        ),
      );
      if (!delta.updated.length) return undefined;
      if (timer) yield* appendObservation(graph, record, source);
      const lease = { id: record.id, epoch };
      if (!events || !record.source.checkpoint?.eventWait) return { lease };

      const patch = (changes: (record: ExecutionRecord) => Partial<TaskRunSource> | undefined) =>
        patchOn(graph, ref, changes, lease, true).pipe(
          Effect.map(result => result && projectTaskSnapshot(result)),
          Effect.mapError(asTaskFailure),
        );
      const snapshot = yield* Effect.tryPromise({
        try: () =>
          pollTaskEventWait(
            {
              claimEvent: (_, waitId, checkpoint) =>
                patch(({ source }) =>
                  source.status === 'waiting' && source.checkpoint?.eventWait?.id === waitId
                    ? { status: 'running', checkpoint }
                    : undefined,
                ),
              cancelEvent: (_, waitId, status, error) =>
                patch(({ source }) =>
                  source.status === 'waiting' && source.checkpoint?.eventWait?.id === waitId
                    ? {
                        status,
                        error,
                        checkpoint: undefined,
                        completedAt: new Date(now()).toISOString(),
                      }
                    : undefined,
                ),
              loadSource: () =>
                read(graph, ref).pipe(
                  Effect.flatMap(row =>
                    row ? Effect.succeed(row.source) : Effect.fail(missingTaskRunFailure(ref)),
                  ),
                  Effect.mapError(asTaskFailure),
                ),
            },
            record.source,
            events,
            async () => now(),
            { settleInTransaction: true },
          ),
        catch: toTaskFailure,
      });
      if (snapshot?.status === 'running') {
        // The claim holds the row lock through settlement. Start a fresh worker lease at handoff.
        yield* graph.runEntityMutationCommand(
          mutations.updateSelection(
            byIdentity(ref)
              .and(row => row.owner.eq(owner))
              .and(row => row.epoch.eq(epoch))
              .toAst(),
            { leaseUntil: now() + leaseMs },
          ),
        );
        return { lease };
      }
      if (snapshot) return { lease: undefined };

      // This poll found no matching Event. Keep the retained subscription but release the run.
      yield* graph.runEntityMutationCommand(
        mutations.updateSelection(byIdentity(ref).toAst(), {
          owner: null,
          leaseUntil: 0,
          revision: record.revision + 2,
        }),
      );
      return undefined;
    });

  const checkpointPersistence: CheckpointPersistence = {
    claim: ref =>
      (retainedEvents && eventHost
        ? retainedEvents
            .transaction((graph, events) => acquire(graph, ref, events))
            .pipe(Effect.uninterruptible)
        : storage.createRuntime().transaction(graph => acquire(graph, ref))
      ).pipe(retryStorageConflict, Effect.mapError(asTaskFailure)),
    renew: (ref, lease) =>
      storage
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
        .pipe(retryStorageConflict, Effect.mapError(asTaskFailure), Effect.uninterruptible)
        .pipe(Effect.asVoid),
    write: (ref, lease, command) => {
      const { checkpoint, ...changes } = command;
      return storage
        .createRuntime()
        .transaction(graph =>
          patchOn(
            graph,
            ref,
            () => ({
              ...changes,
              ...('checkpoint' in command ? { checkpoint: checkpoint ?? undefined } : {}),
            }),
            lease,
          ),
        )
        .pipe(
          retryStorageConflict,
          Effect.flatMap(source => (source ? Effect.succeed(source) : Effect.fail(leaseLost))),
          Effect.mapError(asTaskFailure),
        );
    },
  };

  const driveCheckpoint = (ref: TaskRunIdentity, renew: boolean) =>
    Effect.gen(function* () {
      const task = definitions.get(ref.taskId);
      if (!task?.execution) return false;
      const claim = yield* checkpointPersistence.claim(ref);
      if (!claim) return false;
      const { lease } = claim;
      if (!lease) return true;
      const attempt = { ...lease, settled: false, lock: yield* Effect.makeSemaphore(1) };
      const worker = createInProcessTaskRuntime({
        storage: makeTaskStorage(attempt),
        deferExplicitExecution: true,
        supportsDurableTimers: true,
        readTimerClock: async () => now(),
        events: eventHost,
        createExecutionContext,
      });
      worker.register?.(task);
      const execution = worker.runCheckpoint(ref);
      return yield* (renew ? Effect.raceFirst(execution, keepLease(ref, attempt)) : execution).pipe(
        Effect.ensuring(attempt.lock.withPermits(1)(Effect.void)),
      );
    });

  const driveNextCheckpoint = (renew: boolean) =>
    Effect.gen(function* () {
      if (!definitions.size) return undefined;
      const cutoff = now();
      const dueTimers = selection(Execution, row => row.status.eq('waiting')).and(row =>
        row.timerDueAtMs.lte(cutoff),
      );
      const eligible = selection(Execution, row => row.status.in(['queued', 'running']))
        .or(eventHost ? selection(Execution, row => row.status.eq('waiting')) : dueTimers)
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
          if (!canClaim(source, cutoff, Boolean(eventHost))) continue;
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
    storage: {
      ...storage,
      bindEntities: declarations =>
        storage.bindEntities?.([...declarations, Admission, Observation]),
    },
    entity: Execution,
    tasks,
    eventRuntime: retainedEvents?.runtime,
    checkpointPersistence,
    runCheckpoint: ref => driveCheckpoint(ref, false),
    runNextCheckpoint: () => driveNextCheckpoint(false),
    runWorker,
  };
};
