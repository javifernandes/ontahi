import { stringifyCanonicalJson } from '@ontahi/core';
import {
  applyTaskRunSourcePatch,
  createTaskStorageAdapter,
  duplicateTaskRunFailure,
  missingTaskRunFailure,
  normalizeTaskTrigger,
  type TaskRunCreateInput,
  type TaskRunIdentity,
  type TaskRunSource,
  type TaskStorage,
} from '@ontahi/core/runtime/operation-host';

import { result, settled } from './indexed-db-requests.js';

const runs = 'runs';
const admissions = 'admissions';
const keyOf = ({ taskId, runId }: TaskRunIdentity) => [taskId, runId];
const now = () => new Date().toISOString();

export const createIndexedDbTaskStorage = ({
  namespace,
  indexedDB = globalThis.indexedDB,
}: {
  readonly namespace: string;
  readonly indexedDB?: IDBFactory;
}): TaskStorage => {
  if (!namespace.trim()) throw new Error('An IndexedDB Task Storage namespace is required');

  const transact = async <T>(
    stores: string[],
    mode: IDBTransactionMode,
    work: (transaction: IDBTransaction) => Promise<T>,
  ): Promise<T> => {
    if (!indexedDB) throw new Error('IndexedDB is unavailable');
    const request = indexedDB.open(namespace, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(runs);
      request.result.createObjectStore(admissions);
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
    return source;
  };
  const write = <T>(work: (store: IDBObjectStore) => Promise<T>) =>
    transact([runs], 'readwrite', tx => work(tx.objectStore(runs)));
  const persist = async (
    store: IDBObjectStore,
    source: TaskRunSource,
    patch: Partial<TaskRunSource>,
  ) => {
    const next = applyTaskRunSourcePatch(source, patch, patch.updatedAt ?? now());
    await result(store.put(next, keyOf(source)));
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

  return createTaskStorageAdapter({
    create: input => write(store => insert(store, input)),
    admit: (input, admission) =>
      transact([runs, admissions], 'readwrite', async tx => {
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
};
