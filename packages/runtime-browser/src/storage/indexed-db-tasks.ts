import { stringifyCanonicalJson } from '@ontahi/core';
import {
  applyTaskRunSourcePatch,
  createTaskStorageAdapter,
  duplicateTaskRunFailure,
  eventWaitMatchesOccurrence,
  type EventEmission,
  type EventOccurrence,
  missingTaskRunFailure,
  normalizeTaskTrigger,
  projectTaskSnapshot,
  type TaskFailure,
  type TaskSnapshot,
  type TaskRunCreateInput,
  type TaskRunIdentity,
  type TaskRunSource,
  type TaskStorage,
} from '@ontahi/core/runtime/operation-host';

import { Chunk, Effect, Option, Stream } from 'effect';

import { result, settled } from './indexed-db-requests.js';

const runs = 'runs';
const admissions = 'admissions';
const observations = 'observations';
const events = 'events';
type Observation = { sequence: number; snapshot: TaskSnapshot };
const observationRange = (ref: TaskRunIdentity, after = 0) =>
  IDBKeyRange.bound([...keyOf(ref), after], [...keyOf(ref), Number.MAX_SAFE_INTEGER], true);
const keyOf = ({ taskId, runId }: TaskRunIdentity) => [taskId, runId];
const now = () => new Date().toISOString();

export const createIndexedDbTaskStorage = ({
  namespace,
  indexedDB = globalThis.indexedDB,
}: {
  readonly namespace: string;
  readonly indexedDB?: IDBFactory;
}): TaskStorage & {
  retainEvent(emission: EventEmission, occurrenceId?: string): Promise<EventOccurrence>;
  pollEventWait(ref: TaskRunIdentity): Promise<boolean>;
} => {
  if (!namespace.trim()) throw new Error('An IndexedDB Task Storage namespace is required');

  const transact = async <T>(
    stores: string[],
    mode: IDBTransactionMode,
    work: (transaction: IDBTransaction) => Promise<T>,
  ): Promise<T> => {
    if (!indexedDB) throw new Error('IndexedDB is unavailable');
    const request = indexedDB.open(namespace, 3);
    request.onupgradeneeded = ({ oldVersion }) => {
      const log = request.result.createObjectStore(events, { autoIncrement: true });
      log.createIndex('occurrenceId', 'occurrenceId', { unique: true });
      log.createIndex('event', ['eventId', 'eventVersion']);
      if (oldVersion >= 2) return;
      const journal = request.result.createObjectStore(observations);
      if (oldVersion === 0) {
        request.result.createObjectStore(runs);
        request.result.createObjectStore(admissions);
      } else {
        // Seed an observation baseline for runs created before the journal existed.
        const cursor = request.transaction!.objectStore(runs).openCursor();
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row) return;
          let snapshot: TaskSnapshot | undefined;
          try {
            snapshot = projectTaskSnapshot(row.value as TaskRunSource);
          } catch {
            // Legacy storage could commit rows which fail public snapshot projection.
          }
          if (snapshot) journal.add({ sequence: 1, snapshot }, [...keyOf(snapshot), 1]);
          row.continue();
        };
      }
    };
    const database = await result(request);
    try {
      const transaction = database.transaction(stores, mode);
      const done = settled(transaction);
      try {
        const [value] = await Promise.all([work(transaction), done]);
        return value;
      } catch (error) {
        try {
          transaction.abort();
        } catch {
          // A failed request can already have aborted the transaction.
        }
        await done.catch(() => undefined);
        throw error;
      }
    } finally {
      database.close();
    }
  };

  const load = async (store: IDBObjectStore, ref: TaskRunIdentity): Promise<TaskRunSource> => {
    const source = await result<TaskRunSource | undefined>(store.get(keyOf(ref)));
    if (!source) throw missingTaskRunFailure(ref);
    return source;
  };
  const record = async (transaction: IDBTransaction, source: TaskRunSource) => {
    const journal = transaction.objectStore(observations);
    const previous = await result(journal.openKeyCursor(observationRange(source), 'prev'));
    const sequence = previous ? Number((previous.primaryKey as IDBValidKey[])[2]) + 1 : 1;
    await result(
      journal.add({ sequence, snapshot: projectTaskSnapshot(source) }, [
        ...keyOf(source),
        sequence,
      ]),
    );
  };
  const insert = async (
    store: IDBObjectStore,
    input: TaskRunCreateInput,
  ): Promise<TaskRunSource> => {
    const key = keyOf(input);
    if ((await result(store.count(key))) > 0) throw duplicateTaskRunFailure(input);
    const createdAt = now();
    const source: TaskRunSource = {
      ...input,
      input: input.input,
      trigger: normalizeTaskTrigger(input.trigger),
      status: 'queued',
      createdAt,
      updatedAt: createdAt,
    };
    await result(store.add(source, key));
    await record(store.transaction, source);
    return source;
  };
  const write = <T>(work: (store: IDBObjectStore) => Promise<T>) =>
    transact([runs, observations], 'readwrite', tx => work(tx.objectStore(runs)));
  const persist = async (
    store: IDBObjectStore,
    source: TaskRunSource,
    patch: Partial<TaskRunSource>,
  ) => {
    const publicChange = Object.keys(patch).some(field => field !== 'runtime');
    const next = applyTaskRunSourcePatch(
      'error' in patch ? { ...source, error: patch.error } : source,
      patch,
      publicChange ? (patch.updatedAt ?? now()) : source.updatedAt,
    );
    await result(store.put(next, keyOf(source)));
    // Lease renewal is internal bookkeeping, so it does not add public snapshots.
    if (publicChange) await record(store.transaction, next);
    return next;
  };
  const update = (
    ref: TaskRunIdentity,
    changes: (source: TaskRunSource) => Partial<TaskRunSource> | undefined,
  ) =>
    write(async store => {
      const source = await load(store, ref);
      const patch = changes(source);
      if (!patch) return undefined;
      return persist(store, source, patch);
    });
  const list = (keep: (source: TaskRunSource) => boolean, limit: number) =>
    transact([runs], 'readonly', async tx =>
      (await result<TaskRunSource[]>(tx.objectStore(runs).getAll()))
        .filter(keep)
        .sort((a, b) => (b.createdAt ?? b.updatedAt).localeCompare(a.createdAt ?? a.updatedAt))
        .slice(0, Math.max(0, limit)),
    );

  const storage = createTaskStorageAdapter({
    create: input => write(store => insert(store, input)),
    admit: (input, admission) =>
      transact([runs, admissions, observations], 'readwrite', async tx => {
        const records = tx.objectStore(runs);
        const index = tx.objectStore(admissions);
        const key = [input.taskId, admission.policy, admission.key];
        const prior = await result<string | undefined>(index.get(key));
        if (prior !== undefined) {
          const source = await load(records, { taskId: input.taskId, runId: prior });
          if (
            source.status === 'queued' ||
            source.status === 'running' ||
            source.status === 'waiting' ||
            (source.status === 'failed' &&
              source.error?.code === 'task_effect_outcome_ambiguous') ||
            (source.status === 'completed' && admission.policy === 'skip-if-completed')
          )
            return { source, created: false };
        }
        const source = await insert(records, input);
        await result(index.put(source.runId, key));
        return { source, created: true };
      }),
    load: ref => transact([runs], 'readonly', tx => load(tx.objectStore(runs), ref)),
    update: (ref, patch) => write(async store => persist(store, await load(store, ref), patch)),
    updateIfStatus: (ref, status, patch, expected) =>
      update(ref, source => {
        if (source.status !== status) return undefined;
        if (expected) {
          if (
            stringifyCanonicalJson(source.runtime ?? null) !==
            stringifyCanonicalJson(expected.runtime ?? null)
          )
            return undefined;
          const live = Date.parse(source.runtime?.executionLease?.expiresAt ?? '') > Date.now();
          if (expected.leaseState && live !== (expected.leaseState === 'live')) return undefined;
        }
        return patch;
      }),
    claim: (ref, kind, id, checkpoint) =>
      update(ref, source =>
        source.status === 'waiting' && source.checkpoint?.[kind]?.id === id
          ? { status: 'running', checkpoint }
          : undefined,
      ),
    cancelEvent: (ref, id, status, error) =>
      write(async store => {
        const source = await load(store, ref);
        if (source.status !== 'waiting' || source.checkpoint?.eventWait?.id !== id)
          return undefined;
        return persist(
          store,
          { ...source, error },
          {
            status,
            checkpoint: undefined,
            completedAt: now(),
          },
        );
      }),
    listRecent: limit => list(() => true, limit),
    listRecentForActor: (actor, limit) =>
      list(
        source =>
          source.trigger.actor?.kind === actor.kind &&
          (actor.id === undefined || source.trigger.actor?.id === actor.id),
        limit,
      ),
    listBySubject: ({ subject, statuses, limit }) =>
      list(
        source =>
          source.subject?.type === subject.type &&
          source.subject.id === subject.id &&
          (!statuses || statuses.includes(source.status)),
        limit,
      ),
  });
  return {
    ...storage,
    retainEvent: (emission, occurrenceId = crypto.randomUUID()) =>
      transact([events], 'readwrite', async tx => {
        if (
          !occurrenceId.trim() ||
          !emission.eventId.trim() ||
          !Number.isSafeInteger(emission.eventVersion) ||
          emission.eventVersion < 1
        )
          throw new TypeError('Retained Events require an identity and a positive version.');
        const log = tx.objectStore(events);
        const prior = await result<EventOccurrence | undefined>(
          log.index('occurrenceId').get(occurrenceId),
        );
        const occurrence: EventOccurrence = {
          ...emission,
          kind: 'event-occurrence',
          occurrenceId,
          occurredAt: prior?.occurredAt ?? now(),
        };
        if (prior) {
          if (stringifyCanonicalJson(prior) !== stringifyCanonicalJson(occurrence))
            throw new Error('The retained Event identity already has a different occurrence.');
          return prior;
        }
        await result(log.add(occurrence));
        return occurrence;
      }),
    pollEventWait: ref =>
      transact([runs, observations, events], 'readwrite', async tx => {
        const store = tx.objectStore(runs);
        const source = await load(store, ref);
        const checkpoint = source.checkpoint;
        const wait = checkpoint?.eventWait;
        if (
          source.status !== 'waiting' ||
          !checkpoint ||
          !wait ||
          Date.parse(source.runtime?.executionLease?.expiresAt ?? '') > Date.now()
        )
          return false;

        const deadline = wait.timeoutAt === undefined ? Infinity : Date.parse(wait.timeoutAt);
        const timedOut = () => Date.now() >= deadline;
        if (timedOut() && wait.onTimeout !== 'continue') {
          await persist(store, source, {
            status: 'failed',
            checkpoint: undefined,
            completedAt: now(),
            error: {
              code: 'task_event_wait_timed_out',
              message: `Timed out waiting for Event ${wait.eventId}@${wait.eventVersion}.`,
            },
          });
          return true;
        }

        const index = tx.objectStore(events).index('event');
        const occurrence = await new Promise<EventOccurrence | undefined>((resolve, reject) => {
          const request = index.openCursor(IDBKeyRange.only([wait.eventId, wait.eventVersion]));
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) resolve(undefined);
            else if (
              Date.parse((cursor.value as EventOccurrence).occurredAt) < deadline &&
              eventWaitMatchesOccurrence(wait, cursor.value as EventOccurrence)
            )
              resolve(cursor.value);
            else cursor.continue();
          };
        });
        if (!occurrence && !(wait.onTimeout === 'continue' && timedOut())) return false;
        await persist(store, source, {
          status: 'running',
          checkpoint: {
            version: 1,
            state: checkpoint.state,
            ...(occurrence ? { eventOccurrence: occurrence } : {}),
          },
        });
        return true;
      }),
    observeSnapshots: ref =>
      Stream.paginateChunkEffect(0, after =>
        Effect.tryPromise({
          try: () =>
            transact([runs, observations], 'readonly', async tx => {
              await load(tx.objectStore(runs), ref);
              return result<Observation[]>(
                tx.objectStore(observations).getAll(observationRange(ref, after), 100),
              );
            }),
          catch: (cause): TaskFailure =>
            typeof cause === 'object' && cause !== null && 'reason' in cause
              ? (cause as TaskFailure)
              : { reason: 'task_run_store_failed', message: 'Failed to read Task observations.' },
        }).pipe(
          Effect.flatMap(batch => {
            const snapshots = Chunk.fromIterable(batch.map(entry => entry.snapshot));
            const next = Option.some(batch.at(-1)?.sequence ?? after);
            return batch.length
              ? Effect.succeed([snapshots, next] as const)
              : Effect.as(Effect.sleep(50), [snapshots, next] as const);
          }),
        ),
      ),
  };
};
