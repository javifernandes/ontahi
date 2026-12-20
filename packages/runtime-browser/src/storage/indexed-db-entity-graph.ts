import {
  createInMemoryDataGraphStorage,
  type AnyEntityDefinition,
  type EntityMutationCommandExecutionRuntime,
  type GraphCommandSpec,
  type InMemoryDataset,
  type QueryOrView,
  type OrderedRelationshipCommandExecutionRuntime,
  type ManyToManyRelationshipCommandExecutionRuntime,
  type RelationshipCommandExecutionRuntime,
  type RelationshipFact,
} from '@ontahi/core';
import { Effect, Schedule, Stream } from 'effect';

import { result, settled } from './indexed-db-requests.js';

const storeName = 'entity-graph';
const graphKey = 'snapshot';

type Snapshot = {
  revision: number;
  dataset: InMemoryDataset;
  relationships: RelationshipFact[];
};

export class IndexedDbGraphConflict extends Error {
  constructor() {
    super('Another host committed changes to the IndexedDB Entity graph.');
  }
}

/** Retry only IndexedDB snapshot conflicts. The caller must supply replay-safe work. */
export const retryIndexedDbGraphConflict = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.retry(effect, {
    schedule: Schedule.spaced(5).pipe(Schedule.intersect(Schedule.recurs(8))),
    while: error => error instanceof IndexedDbGraphConflict,
  });

type Graph = ReturnType<ReturnType<typeof createInMemoryDataGraphStorage>['createRuntime']>;

export const createIndexedDbEntityGraph = ({
  namespace,
  indexedDB = globalThis.indexedDB,
}: {
  readonly namespace: string;
  readonly indexedDB?: IDBFactory;
}) => {
  if (!namespace.trim()) throw new Error('An IndexedDB Entity graph namespace is required');
  let entities: readonly AnyEntityDefinition[] = [];

  const withStore = async <A>(
    mode: IDBTransactionMode,
    work: (store: IDBObjectStore) => Promise<A>,
  ) => {
    if (!indexedDB) throw new Error('IndexedDB is unavailable');
    const request = indexedDB.open(namespace, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    const database = await result(request);
    try {
      const transaction = database.transaction(storeName, mode);
      const done = settled(transaction);
      try {
        const [value] = await Promise.all([work(transaction.objectStore(storeName)), done]);
        return value;
      } catch (error) {
        try {
          transaction.abort();
        } catch {
          // IndexedDB may already have rolled back a failed request.
        }
        await done.catch(() => undefined);
        throw error;
      }
    } finally {
      database.close();
    }
  };
  const readSnapshot = () =>
    withStore('readonly', async store => {
      const stored: Snapshot | undefined = await result(store.get(graphKey));
      return stored ?? { revision: 0, dataset: {}, relationships: [] };
    });
  const commit = ({ revision, dataset, relationships }: Snapshot) =>
    withStore('readwrite', async store => {
      const current: Snapshot | undefined = await result(store.get(graphKey));
      if ((current?.revision ?? 0) !== revision) throw new IndexedDbGraphConflict();
      await result(store.put({ revision: revision + 1, dataset, relationships }, graphKey));
    });
  const memory = ({ dataset, relationships }: Snapshot) =>
    createInMemoryDataGraphStorage({ dataset, relationships, entities });
  const io = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: cause => (cause instanceof Error ? cause : new Error(String(cause))),
    });
  const graph = io(readSnapshot).pipe(Effect.map(snapshot => memory(snapshot).createRuntime()));
  // Graph work can yield between statements. Keep the IDB write transaction short and
  // compare its revision atomically, so an older snapshot cannot overwrite a takeover.
  const transaction = <A, E, R>(work: (runtime: Graph) => Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const snapshot = yield* io(readSnapshot);
      const value = yield* work(memory(snapshot).createRuntime());
      yield* io(() => commit(snapshot)).pipe(Effect.uninterruptible);
      return value;
    });
  const createRuntime = () => ({
    get: <P, A>(read: QueryOrView<P, A>, params: P) =>
      Effect.flatMap(graph, runtime => runtime.get(read, params)),
    run: <P, A>(read: QueryOrView<P, A>, params: P) =>
      Effect.flatMap(graph, runtime => runtime.run(read, params)),
    count: <P, A>(read: QueryOrView<P, A>, params: P) =>
      Effect.flatMap(graph, runtime => runtime.count(read, params)),
    stream: <P, A>(read: QueryOrView<P, A>, params: P) =>
      Stream.unwrap(Effect.map(graph, runtime => runtime.stream(read, params))),
    runCommand: <A = void>(command: GraphCommandSpec<any, any, A>) =>
      transaction(runtime => runtime.runCommand(command)),
    runEntityMutationCommand: (command =>
      transaction(runtime =>
        runtime.runEntityMutationCommand(command),
      )) satisfies EntityMutationCommandExecutionRuntime<Error>['runEntityMutationCommand'],
    runRelationshipCommand: (command =>
      transaction(runtime =>
        runtime.runRelationshipCommand(command),
      )) satisfies RelationshipCommandExecutionRuntime<Error>['runRelationshipCommand'],
    runManyToManyRelationshipCommand: (command =>
      transaction(runtime =>
        runtime.runManyToManyRelationshipCommand(command),
      )) satisfies ManyToManyRelationshipCommandExecutionRuntime<Error>['runManyToManyRelationshipCommand'],
    runOrderedRelationshipCommand: (command =>
      transaction(runtime =>
        runtime.runOrderedRelationshipCommand(command),
      )) satisfies OrderedRelationshipCommandExecutionRuntime<Error>['runOrderedRelationshipCommand'],
    observe: <P, A>(read: QueryOrView<P, A>, params: P) =>
      Stream.repeatEffectWithSchedule(io(readSnapshot), Schedule.spaced(250)).pipe(
        Stream.changesWith((left, right) => left.revision === right.revision),
        Stream.mapEffect(snapshot => memory(snapshot).createRuntime().run(read, params)),
      ),
    transaction,
  });
  return {
    bindEntities: (definitions: readonly AnyEntityDefinition[]) => {
      entities = definitions;
    },
    graphReadCapabilities: { relationSelections: true as const },
    createRuntime,
    readEntityData: async (query: Parameters<ReturnType<typeof memory>['readEntityData']>[0]) =>
      memory(await readSnapshot()).readEntityData(query),
  };
};
