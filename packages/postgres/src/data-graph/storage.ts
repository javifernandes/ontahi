import {
  type TransactionalEventAcceptance,
  createRuntimeReflectedRelatedEntityDataReader,
  type AnyEntityDefinition,
  type DataGraphDefaultStorage,
  type ReplicatedCollectionStorage,
} from '@ontahi/core';
import type { Pool } from 'pg';

import {
  createPostgresReplicatedCollectionStorage,
  type PostgresReplicatedCollectionStorageOptions,
} from '../replication/storage.js';

import {
  inferPostgresMappings,
  type PostgresDataGraphMappingOverrides,
  type PostgresDataGraphNaming,
  type PostgresEntityMapping,
} from './mapping.js';
import {
  createPostgresReflectedEntityDataReader,
  type PostgresReflectedEntityDataReaderOptions,
} from './reflected-entity-data.js';
import {
  createPostgresDataGraphRuntime,
  type PostgresTransactionDataGraphRuntime,
} from './runtime.js';

export type PostgresDataGraphStorage =
  DataGraphDefaultStorage<PostgresTransactionDataGraphRuntime> & {
    kind: 'postgres';
    replicatedCollectionStorage: ReplicatedCollectionStorage;
  };

type StorageOptions = {
  pool: Pick<Pool, 'connect' | 'query'>;
  mappings?: readonly PostgresEntityMapping[];
  naming?: PostgresDataGraphNaming;
  overrides?: PostgresDataGraphMappingOverrides;
  pageSizeOptions?: PostgresReflectedEntityDataReaderOptions['pageSizeOptions'];
  atomicEvents?: (client: Pick<Pool, 'query'>) => TransactionalEventAcceptance;
  replicatedCollections?: Omit<PostgresReplicatedCollectionStorageOptions, 'pool'>;
};

export const preparePostgresDataGraphStorage = (options: StorageOptions) => {
  let mappings = options.mappings;
  let entities: readonly AnyEntityDefinition[] | undefined;
  const hasExplicitMappings = Boolean(options.mappings);
  const getMappings = () => {
    if (!mappings) {
      throw new Error(
        'PostgreSQL storage has no entities. Pass it to ontahi({ storage, entities }) or provide mappings explicitly.',
      );
    }
    return mappings;
  };
  const getEntities = () => {
    if (!entities) {
      throw new Error(
        'PostgreSQL storage has no entities. Bind it through ontahi({ storage, entities }).',
      );
    }
    return entities;
  };
  const storage: PostgresDataGraphStorage = {
    kind: 'postgres',
    replicatedCollectionStorage: createPostgresReplicatedCollectionStorage({
      pool: options.pool,
      ...options.replicatedCollections,
    }),
    graphReadCapabilities: { relationSelections: true },
    bindEntities: declarations => {
      entities = declarations;
      if (!hasExplicitMappings) mappings = inferPostgresMappings(declarations, options);
    },
    createRuntime: () =>
      createPostgresDataGraphRuntime({
        pool: options.pool,
        mappings: getMappings(),
        atomicEvents: options.atomicEvents,
      }),
    readEntityData: query =>
      createPostgresReflectedEntityDataReader({
        pool: options.pool,
        mappings: getMappings(),
        pageSizeOptions: options.pageSizeOptions,
      }).readEntityData(query),
    readRelatedEntityData: query =>
      createRuntimeReflectedRelatedEntityDataReader({
        createRuntime: () =>
          createPostgresDataGraphRuntime({
            pool: options.pool,
            mappings: getMappings(),
          }),
        getEntities,
      }).readRelatedEntityData(query),
  };
  const runtimeOnConnection = (client: Pick<Pool, 'query'>) =>
    createPostgresDataGraphRuntime({
      pool: { query: client.query.bind(client) },
      mappings: getMappings(),
    });
  return { storage, runtimeOnConnection };
};

export const createPostgresDataGraphStorage = (options: StorageOptions): PostgresDataGraphStorage =>
  preparePostgresDataGraphStorage(options).storage;
