import type { BrowserSnapshotStorage } from './contracts.js';
import { result, settled } from './indexed-db-requests.js';
import { validateRelationshipFacts, validateRows } from './schema.js';

const storeName = 'entities';
const relationshipsKey = ['relationship-facts'];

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
        const [rows, relationships = []] = await Promise.all([
          Promise.all(entities.map(({ definition }) => result(store.get(definition.name)))),
          result(store.get(relationshipsKey)),
          done,
        ]);
        const dataset = Object.fromEntries(
          entities.map(({ definition }, index) => [
            definition.name,
            validateRows(definition, rows[index] ?? []),
          ]),
        );
        return {
          dataset,
          relationships: validateRelationshipFacts(entities, dataset, relationships),
        };
      } finally {
        database.close();
      }
    },
    save: async (entities, { dataset, relationships }) => {
      const rows = entities.map(
        ({ definition }) =>
          [definition.name, validateRows(definition, dataset[definition.name] ?? [])] as const,
      );
      const facts = validateRelationshipFacts(entities, Object.fromEntries(rows), relationships);
      const database = await open();
      try {
        const transaction = database.transaction(storeName, 'readwrite');
        const done = settled(transaction);
        try {
          const store = transaction.objectStore(storeName);
          for (const [name, values] of rows) store.put(values, name);
          store.put(facts, relationshipsKey);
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
