import {
  entity,
  field,
  mutateEntity,
  query,
  selection,
  type AnyEntityDefinition,
  type DataGraphDefaultStorage,
  type DataGraphExecutionRuntime,
  type DataGraphTransactionCapability,
  type EntityMutationCommandExecutionRuntime,
  type InferEntityRecord,
} from '@ontahi/core';
import {
  applyTaskRunSourcePatch,
  createTaskStorageAdapter,
  deferredTaskRuntimeName,
  duplicateTaskRunFailure,
  missingTaskRunFailure,
  normalizeTaskTrigger,
  pollTaskEventDelivery,
  requireTaskEventDelivery,
  type TaskEventWaitDelivery,
  projectTaskSnapshot,
  toTaskFailure,
  type EventRuntime,
  type TaskFailure,
  type TaskRunCreateInput,
  type TaskRunIdentity,
  type TaskRunSource,
  type TaskStartAdmission,
  type TaskSnapshot,
  type TaskStorage,
} from '@ontahi/core/runtime/operation-host';
import { stringifyCanonicalJson } from '@ontahi/core/value/json';
import { Effect, Schedule, Stream } from 'effect';

import type { CheckpointAttempt } from './checkpoint-driver.js';
import type { CheckpointLease, CheckpointPersistence } from './checkpoint-persistence.js';

const PortableExecution = entity('OntahiTaskExecution', {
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
});

const Admission = entity('OntahiTaskExecutionAdmission', {
  id: field.id(),
  runId: field.string(),
  revision: field.number(),
});
const admissions = mutateEntity(Admission);

const Observation = entity('OntahiTaskExecutionObservation', {
  id: field.id(),
  executionId: field.string(),
  sequence: field.number(),
  snapshot: field.json<TaskSnapshot>(),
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

type ExecutionRecord = InferEntityRecord<typeof PortableExecution.fields>;
const entityTaskLeaseLost: TaskFailure = {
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

export const entityHostTaskRuntimeName = 'entity-host-task';

const isHostExecution = (source: TaskRunSource) =>
  source.runtime?.name === entityHostTaskRuntimeName;

const releasesLease = (source: TaskRunSource) =>
  source.status !== 'running' && !(isHostExecution(source) && source.status === 'waiting');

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

const canonicalStoredJson = (value: unknown) =>
  stringifyCanonicalJson(JSON.parse(JSON.stringify(value ?? null)));

const hasLiveRuntimeLease = (source: TaskRunSource, now: number) =>
  Date.parse(source.runtime?.executionLease?.expiresAt ?? '') > now;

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
export type EntityTaskGraphStorage = DataGraphDefaultStorage<
  GraphRuntime & DataGraphTransactionCapability<GraphRuntime, Error>
>;

export const createEntityTaskPersistence = <TStorage extends EntityTaskGraphStorage>({
  storage,
  executionEntity: Execution = PortableExecution,
  leaseMs = 3_000,
  now = Date.now,
  isDuplicateRun = () => false,
  isTransientConflict = () => false,
  retainedEvents,
  retainedEventDelivery,
}: {
  storage: TStorage;
  executionEntity?: typeof PortableExecution;
  leaseMs?: number;
  now?: () => number;
  isDuplicateRun?: (error: Error) => boolean;
  isTransientConflict?: (error: Error) => boolean;
  retainedEventDelivery?: (graph: GraphRuntime) => TaskEventWaitDelivery;
  retainedEvents?: {
    runtime: EventRuntime;
    transaction: <A>(
      work: (graph: GraphRuntime, events: EventRuntime) => Effect.Effect<A, Error | TaskFailure>,
    ) => Effect.Effect<A, Error | TaskFailure>;
  };
}) => {
  if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0)
    throw new RangeError('Task lease duration must be a positive integer.');
  const byIdentity = (ref: TaskRunIdentity) =>
    selection(Execution, row => row.id.eq(JSON.stringify([ref.taskId, ref.runId])));

  const read = (graph: GraphRuntime, ref: TaskRunIdentity) =>
    graph.get(query(Execution).where(byIdentity(ref)), undefined);

  const mutations = mutateEntity(Execution);
  const owner = globalThis.crypto.randomUUID();
  let eventHostActive = retainedEventDelivery !== undefined;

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
        return yield* Effect.fail(entityTaskLeaseLost);
      // A control-plane write must not replace an active worker's checkpoint.
      if (!lease && record.leaseUntil > currentTime) return undefined;
      const proposed = changes(record);
      if (!proposed) return undefined;
      const source = applyTaskRunSourcePatch(
        record.source,
        proposed,
        proposed.updatedAt ?? new Date(currentTime).toISOString(),
      );
      // Lease heartbeats and releases keep the public snapshot unchanged.
      const observe =
        proposed.updatedAt !== record.source.updatedAt ||
        canonicalStoredJson(projectTaskSnapshot(source)) !==
          canonicalStoredJson(projectTaskSnapshot(record.source));
      // A second writer can change the row after the read in a READ COMMITTED transaction.
      const parked = releasesLease(source);
      const delta = yield* graph.runEntityMutationCommand(
        mutations.updateSelection(
          byIdentity(ref)
            .and(row => row.revision.eq(record.revision))
            .toAst(),
          {
            ...metadata(source),
            source,
            revision: record.revision + 1,
            observationSequence: record.observationSequence + Number(observe),
            ...(parked ? { owner: null, leaseUntil: 0 } : {}),
          },
        ),
      );
      if (!delta.updated.length) return yield* Effect.fail(writeConflict);
      if (observe) yield* appendObservation(graph, record, source);
      return source;
    });

  const createOn = (graph: GraphRuntime, input: TaskRunCreateInput) =>
    Effect.gen(function* () {
      if (yield* read(graph, input)) return yield* Effect.fail(duplicateTaskRunFailure(input));
      const createdAtMs = now();
      const createdAt = new Date(createdAtMs).toISOString();
      const source: TaskRunSource = {
        ...input,
        input: input.input,
        status: 'queued',
        trigger: normalizeTaskTrigger(input.trigger),
        createdAt,
        updatedAt: createdAt,
      };
      const hosted = isHostExecution(source);
      yield* graph
        .runEntityMutationCommand(
          mutations.create({
            id: JSON.stringify([input.taskId, input.runId]),
            ...metadata(source),
            createdAt,
            owner: hosted ? owner : null,
            epoch: hosted ? 1 : 0,
            revision: 0,
            observationSequence: 0,
            leaseUntil: hosted ? createdAtMs + leaseMs : 0,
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

  const readExecutionPage = (
    eligible: ReturnType<typeof byIdentity>,
    pageSize: number,
    cursor?: Pick<ExecutionRecord, 'createdAt' | 'id'>,
  ) =>
    Effect.gen(function* () {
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
      return yield* storage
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
    });

  const makeTaskStorage = (lease?: CheckpointAttempt) => {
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
                    if (source && releasesLease(source)) lease.settled = true;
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
        if (lease) return runPersistence(checkpointPersistence.load(ref, lease));
        const record = await runPersistence(
          read(storage.createRuntime(), ref).pipe(retryStorageConflict),
        );
        if (!record) throw missingTaskRunFailure(ref);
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
                      if (releasesLease(source)) lease.settled = true;
                    }),
                  ),
                ),
            ),
          );
        }
        const source = await patch(ref, () => changes);
        if (!source) throw entityTaskLeaseLost;
        return source;
      },
      updateIfStatus: (ref, status, changes, expected) =>
        patch(ref, ({ source }) => {
          if (source.status !== status) return undefined;
          if (
            expected &&
            canonicalStoredJson(source.runtime) !== canonicalStoredJson(expected.runtime)
          )
            return undefined;
          if (expected?.leaseState) {
            const live = hasLiveRuntimeLease(source, now());
            if (live !== (expected.leaseState === 'live')) return undefined;
          }
          return changes;
        }),
      claim: (ref, kind, waitId, checkpoint) =>
        patch(ref, ({ source }) =>
          source.status === 'waiting' && source.checkpoint?.[kind]?.id === waitId
            ? { status: 'running', checkpoint }
            : undefined,
        ),
      claimTimer: (ref, timerId, checkpoint) =>
        patch(ref, ({ source }) => {
          const timer = source.checkpoint?.timer;
          if (
            source.status !== 'waiting' ||
            !timer ||
            timer.id !== timerId ||
            timer.dueAtMs > now() ||
            hasLiveRuntimeLease(source, now())
          )
            return undefined;
          return { status: 'running', checkpoint };
        }),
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
    const discoverWaits = (
      runtimeName: string,
      taskIds: readonly string[],
      kind: 'timer' | 'event',
    ) =>
      Effect.gen(function* () {
        if (!taskIds.length) return [];
        const cutoff = now();
        const waiting = selection(Execution, row => row.status.eq('waiting'));
        const withoutTimer = selection(Execution, row => row.timerDueAtMs.isNull());
        const waitingCandidates = waiting.and(
          kind === 'timer'
            ? withoutTimer.or(selection(Execution, row => row.timerDueAtMs.lte(cutoff)))
            : withoutTimer,
        );
        const target = waitingCandidates
          .or(selection(Execution, row => row.status.eq('running')))
          .and(row => row.leaseUntil.lte(cutoff));
        const registered = new Set(taskIds);
        const candidates = yield* storage
          .createRuntime()
          .run(
            query(Execution)
              .where(target)
              .orderBy(row => row.createdAt.asc())
              .orderBy(row => row.id.asc()),
            undefined,
          )
          .pipe(retryStorageConflict, Effect.mapError(asTaskFailure));
        return candidates.flatMap(({ source }) => {
          const { taskId, runId, status, checkpoint } = source;
          if (
            !checkpoint ||
            source.runtime?.name !== runtimeName ||
            !registered.has(taskId) ||
            hasLiveRuntimeLease(source, cutoff)
          )
            return [];
          const ref = { taskId, runId };
          if (kind === 'event') {
            const ready =
              status === 'running'
                ? checkpoint.eventResume
                : checkpoint.eventWait && checkpoint.eventWait.onTimeout !== 'continue';
            return ready ? [ref] : [];
          }
          if (status === 'running') return checkpoint.timerResume ? [ref] : [];
          if (checkpoint.eventWait?.onTimeout === 'continue') return [ref];
          const timer = checkpoint.timer;
          return timer && timer.dueAtMs <= cutoff && timer.id
            ? [{ ...ref, timerId: timer.id }]
            : [];
        });
      });
    const listRunnableSubmissions: NonNullable<TaskStorage['listRunnableSubmissions']> = (
      runtimeName,
      taskIds,
      limit,
    ) =>
      Effect.gen(function* () {
        if (!taskIds.length || limit <= 0) return [];
        const cutoff = now();
        const eligible = selection(Execution, row => row.leaseUntil.lte(cutoff)).and(row =>
          row.createdAt.lte(new Date(cutoff).toISOString()),
        );
        const registered = new Set(taskIds);
        const pending: TaskRunIdentity[] = [];
        const pageSize = 32;
        let cursor: Pick<ExecutionRecord, 'createdAt' | 'id'> | undefined;
        while (true) {
          const page = yield* readExecutionPage(eligible, pageSize, cursor);
          for (const { source } of page) {
            const { taskId, runId, status, runtime } = source;
            if (
              runtime?.name === runtimeName &&
              registered.has(taskId) &&
              runtime.submissionProtocol === 'journal-v1' &&
              runtime.runId === undefined &&
              (status === 'queued' || runtime.submissionJournal !== undefined) &&
              !hasLiveRuntimeLease(source, cutoff)
            ) {
              pending.push({ taskId, runId });
              if (pending.length === limit) return pending;
            }
          }
          if (page.length < pageSize) return pending;
          cursor = page[page.length - 1];
        }
      });
    return {
      ...adapter,
      observeSnapshots,
      listRunnableSubmissions,
      readTimerClock: () => Effect.sync(now),
      listRunnableTimers: (runtimeName: string, taskIds: readonly string[]) =>
        discoverWaits(runtimeName, taskIds, 'timer'),
      listRunnableEventWaits: (runtimeName: string, taskIds: readonly string[]) =>
        discoverWaits(runtimeName, taskIds, 'event'),
    };
  };

  const control = makeTaskStorage();
  const pollEventOn = (
    graph: GraphRuntime,
    source: TaskRunSource,
    delivery: TaskEventWaitDelivery,
    patch: (
      changes: (record: ExecutionRecord) => Partial<TaskRunSource> | undefined,
    ) => Effect.Effect<TaskSnapshot | undefined, TaskFailure>,
    deadlinePoll = false,
  ) =>
    Effect.tryPromise({
      try: () =>
        pollTaskEventDelivery(
          {
            claimEvent: (_, waitId, checkpoint) =>
              patch(({ source }) =>
                source.status === 'waiting' && source.checkpoint?.eventWait?.id === waitId
                  ? {
                      status: 'running',
                      checkpoint: deadlinePoll ? { ...checkpoint, timerResume: true } : checkpoint,
                    }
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
              read(graph, source).pipe(
                Effect.flatMap(row =>
                  row ? Effect.succeed(row.source) : Effect.fail(missingTaskRunFailure(source)),
                ),
                Effect.mapError(asTaskFailure),
              ),
          },
          source,
          delivery,
          async () => now(),
          { settleInTransaction: true },
        ),
      catch: error => (error instanceof Error ? asTaskFailure(error) : toTaskFailure(error)),
    });

  const pollEventDeadline =
    retainedEvents &&
    ((source: TaskRunSource) =>
      retainedEvents
        .transaction((graph, events) =>
          Effect.gen(function* () {
            const record = yield* read(graph, source);
            const wait = source.checkpoint?.eventWait;
            const token = source.runtime?.executionLease?.token;
            const current = record?.source;
            if (
              !record ||
              current?.status !== 'waiting' ||
              wait?.onTimeout !== 'continue' ||
              current.checkpoint?.eventWait?.id !== wait.id ||
              !token ||
              current.runtime?.executionLease?.token !== token ||
              !hasLiveRuntimeLease(current, now()) ||
              record.leaseUntil > now()
            )
              return undefined;

            // Hold the execution row through Event delivery settlement, even if the runtime lease
            // expires while the transaction is in flight.
            const locked = yield* graph.runEntityMutationCommand(
              mutations.updateSelection(
                byIdentity(source)
                  .and(row => row.revision.eq(record.revision))
                  .toAst(),
                { revision: record.revision + 1 },
              ),
            );
            if (!locked.updated.length) return undefined;
            return yield* pollEventOn(
              graph,
              current,
              requireTaskEventDelivery(events),
              changes =>
                patchOn(graph, source, changes).pipe(
                  Effect.map(result => result && projectTaskSnapshot(result)),
                  Effect.mapError(asTaskFailure),
                ),
              true,
            );
          }),
        )
        .pipe(retryStorageConflict, Effect.mapError(asTaskFailure), Effect.uninterruptible));

  const acquire = (
    graph: GraphRuntime,
    ref: TaskRunIdentity,
    delivery?: () => TaskEventWaitDelivery,
  ) =>
    Effect.gen(function* () {
      const record = yield* read(graph, ref);
      const currentTime = now();
      if (
        !record ||
        record.leaseUntil > currentTime ||
        !canClaim(record.source, currentTime, Boolean(delivery))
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
      if (!delivery || !record.source.checkpoint?.eventWait) return { lease };

      const patch = (changes: (record: ExecutionRecord) => Partial<TaskRunSource> | undefined) =>
        patchOn(graph, ref, changes, lease, true).pipe(
          Effect.map(result => result && projectTaskSnapshot(result)),
          Effect.mapError(asTaskFailure),
        );
      const snapshot = yield* pollEventOn(graph, record.source, delivery(), patch);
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
      (retainedEvents && eventHostActive
        ? retainedEvents
            .transaction((graph, events) =>
              acquire(graph, ref, () => requireTaskEventDelivery(events)),
            )
            .pipe(Effect.uninterruptible)
        : storage
            .createRuntime()
            .transaction(graph =>
              acquire(graph, ref, retainedEventDelivery && (() => retainedEventDelivery(graph))),
            )
      ).pipe(retryStorageConflict, Effect.mapError(asTaskFailure)),
    load: (ref, lease) =>
      read(storage.createRuntime(), ref).pipe(
        retryStorageConflict,
        Effect.flatMap(record =>
          record && ownsLease(record, lease, now())
            ? Effect.succeed(record.source)
            : Effect.fail(entityTaskLeaseLost),
        ),
        Effect.mapError(asTaskFailure),
      ),
    renew: (ref, lease) =>
      storage
        .createRuntime()
        .transaction(graph =>
          Effect.gen(function* () {
            const record = yield* read(graph, ref);
            const currentTime = now();
            if (!record || !ownsLease(record, lease, currentTime))
              return yield* Effect.fail(entityTaskLeaseLost);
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
          Effect.flatMap(source =>
            source ? Effect.succeed(source) : Effect.fail(entityTaskLeaseLost),
          ),
          Effect.mapError(asTaskFailure),
        );
    },
  };

  const claimHostExecution: CheckpointPersistence['claim'] = ref =>
    read(storage.createRuntime(), ref).pipe(
      retryStorageConflict,
      Effect.flatMap(record =>
        record &&
        isHostExecution(record.source) &&
        record.source.status === 'queued' &&
        ownsLease(record, { id: record.id, epoch: 1 }, now())
          ? Effect.succeed({ lease: { id: record.id, epoch: 1 } })
          : Effect.fail(entityTaskLeaseLost),
      ),
      Effect.mapError(asTaskFailure),
    );

  const failExpiredHostExecution = (ref: TaskRunIdentity) =>
    storage
      .createRuntime()
      .transaction(graph =>
        patchOn(graph, ref, ({ source }) => {
          if (!isHostExecution(source) || !['queued', 'running', 'waiting'].includes(source.status))
            return undefined;
          return {
            status: 'failed',
            completedAt: new Date(now()).toISOString(),
            error: {
              code: 'task_effect_outcome_ambiguous',
              message:
                'The execution host stopped renewing its lease. Check its effects before retrying.',
            },
          };
        }),
      )
      .pipe(retryStorageConflict, Effect.mapError(asTaskFailure));

  const runNextCheckpoint = (
    execute: (ref: TaskRunIdentity) => Effect.Effect<boolean, TaskFailure>,
  ) =>
    Effect.gen(function* () {
      const cutoff = now();
      const dueTimers = selection(Execution, row => row.status.eq('waiting')).and(row =>
        row.timerDueAtMs.lte(cutoff),
      );
      const eligible = selection(Execution, row => row.status.in(['queued', 'running']))
        .or(eventHostActive ? selection(Execution, row => row.status.eq('waiting')) : dueTimers)
        .or(selection(Execution, row => row.status.eq('waiting')).and(row => row.leaseUntil.gt(0)))
        .and(row => row.leaseUntil.lte(cutoff))
        .and(row => row.createdAt.lte(new Date(cutoff).toISOString()));
      const pageSize = 32;
      let cursor: Pick<ExecutionRecord, 'createdAt' | 'id'> | undefined;
      while (true) {
        const candidates = yield* readExecutionPage(eligible, pageSize, cursor);
        for (const { source } of candidates) {
          const ref = { taskId: source.taskId, runId: source.runId };
          if (isHostExecution(source)) {
            if (yield* failExpiredHostExecution(ref)) return ref;
          } else if (canClaim(source, cutoff, eventHostActive) && (yield* execute(ref))) {
            return ref;
          }
        }
        if (candidates.length < pageSize) return undefined;
        cursor = candidates[candidates.length - 1];
      }
    });

  return {
    storage: {
      ...storage,
      bindEntities: (declarations: readonly AnyEntityDefinition[]) =>
        storage.bindEntities?.([...declarations, Admission, Observation]),
    },
    entity: Execution,
    control,
    makeTaskStorage,
    setRetainedEventsEnabled: (enabled: boolean) => {
      eventHostActive =
        retainedEventDelivery !== undefined || (enabled && retainedEvents !== undefined);
    },
    checkpointPersistence,
    pollEventDeadline,
    claimHostExecution,
    runNextCheckpoint,
  };
};

export { runFencedCheckpoint } from './checkpoint-driver.js';

export { PortableExecution as TaskExecutionEntity };

export const runEntityTaskWorker = (
  runNextCheckpoint: () => Effect.Effect<TaskRunIdentity | undefined, TaskFailure>,
  { pollIntervalMs = 1_000 }: { pollIntervalMs?: number } = {},
) =>
  Effect.gen(function* () {
    if (
      !Number.isSafeInteger(pollIntervalMs) ||
      pollIntervalMs <= 0 ||
      pollIntervalMs > 2_147_483_647
    ) {
      return yield* Effect.fail({
        reason: 'task_worker_invalid_poll_interval',
        message: 'Task worker poll interval must be between 1 and 2147483647 milliseconds.',
      } satisfies TaskFailure);
    }
    while (true) {
      const ref = yield* runNextCheckpoint().pipe(
        Effect.catchAll(error =>
          error.reason === entityTaskLeaseLost.reason
            ? Effect.succeed(undefined)
            : Effect.fail(error),
        ),
      );
      if (!ref) yield* Effect.sleep(pollIntervalMs);
    }
  });
