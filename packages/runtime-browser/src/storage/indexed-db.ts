import type { BrowserSnapshotStorage } from './contracts.js';
import { validateRows } from './schema.js';

const storeName = 'entities';

const result = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });

const settled = (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction aborted'));
  });

export const createIndexedDbStorage = ({
  namespace,
  indexedDB = globalThis.indexedDB,
}: {
  readonly namespace: string;
  readonly indexedDB?: IDBFactory;
}): BrowserSnapshotStorage => {
  if (!namespace.trim()) throw new Error('An IndexedDB namespace is required');
  const open = () => {
    if (!indexedDB) throw new Error('IndexedDB is unavailable');
    const request = indexedDB.open(namespace, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    return result(request);
  };

  return {
    load: async entities => {
      const database = await open();
      try {
        const transaction = database.transaction(storeName, 'readonly');
        const done = settled(transaction);
        const store = transaction.objectStore(storeName);
        const [rows] = await Promise.all([
          Promise.all(entities.map(({ definition }) => result(store.get(definition.name)))),
          done,
        ]);
        return Object.fromEntries(
          entities.map(({ definition }, index) => [
            definition.name,
            validateRows(definition, rows[index] ?? []),
          ]),
        );
      } finally {
        database.close();
      }
    },
    save: async (entities, dataset) => {
      const rows = entities.map(
        ({ definition }) =>
          [definition.name, validateRows(definition, dataset[definition.name] ?? [])] as const,
      );
      const database = await open();
      try {
        const transaction = database.transaction(storeName, 'readwrite');
        const done = settled(transaction);
        try {
          const store = transaction.objectStore(storeName);
          for (const [name, values] of rows) store.put(values, name);
        } catch (error) {
          transaction.abort();
          await done.catch(() => undefined);
          throw error;
        }
        await done;
      } finally {
        database.close();
      }
    },
  };
};
