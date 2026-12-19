import {
  createRuntimeReflectedRelatedEntityDataReader,
  type AnyEntityDefinition,
  type DataGraphDefaultStorage,
} from '@ontahi/core';
import type { Pool, PoolConnection } from 'mysql2/promise';

import {
  inferMysqlMappings,
  type MysqlDataGraphMappingOverrides,
  type MysqlDataGraphNaming,
  type MysqlEntityMapping,
} from './mapping.js';
import {
  createMysqlReflectedEntityDataReader,
  type MysqlReflectedEntityDataReaderOptions,
} from './reflected-entity-data.js';
import {
  createMysqlDataGraphRuntime,
  createMysqlTransactionRuntime,
  type MysqlTransactionDataGraphRuntime,
  type MysqlAtomicEvents,
} from './runtime.js';

export type MysqlDataGraphStorage = DataGraphDefaultStorage<MysqlTransactionDataGraphRuntime> & {
  kind: 'mysql';
};

type MysqlDataGraphStorageOptions = {
  pool: Pick<Pool, 'getConnection' | 'execute'>;
  mappings?: readonly MysqlEntityMapping[];
  naming?: MysqlDataGraphNaming;
  overrides?: MysqlDataGraphMappingOverrides;
  pageSizeOptions?: NonNullable<MysqlReflectedEntityDataReaderOptions['pageSizeOptions']>;
};

export const prepareMysqlDataGraphStorage = (
  options: MysqlDataGraphStorageOptions & { atomicEvents?: MysqlAtomicEvents },
) => {
  let mappings = options.mappings;
  let entities: readonly AnyEntityDefinition[] | undefined;
  const hasExplicitMappings = Boolean(options.mappings);
  const getMappings = () => {
    if (!mappings) {
      throw new Error(
        'MySQL storage has no entities. Pass it to ontahi({ storage, entities }) or provide mappings explicitly.',
      );
    }
    return mappings;
  };
  const getEntities = () => {
    if (!entities) {
      throw new Error(
        'MySQL storage has no entities. Bind it through ontahi({ storage, entities }).',
      );
    }
    return entities;
  };
  const storage: MysqlDataGraphStorage = {
    kind: 'mysql',
    graphReadCapabilities: { relationSelections: true },
    bindEntities: declarations => {
      entities = declarations;
      if (!hasExplicitMappings) mappings = inferMysqlMappings(declarations, options);
    },
    createRuntime: () =>
      createMysqlDataGraphRuntime({
        pool: options.pool,
        mappings: getMappings(),
        atomicEvents: options.atomicEvents,
      }),
    readEntityData: query =>
      createMysqlReflectedEntityDataReader({
        pool: options.pool,
        mappings: getMappings(),
        pageSizeOptions: options.pageSizeOptions,
      }).readEntityData(query),
    readRelatedEntityData: query =>
      createRuntimeReflectedRelatedEntityDataReader({
        createRuntime: () =>
          createMysqlDataGraphRuntime({
            pool: options.pool,
            mappings: getMappings(),
          }),
        getEntities,
      }).readRelatedEntityData(query),
  };
  return {
    storage,
    runtimeOnConnection: (connection: PoolConnection) =>
      createMysqlTransactionRuntime(connection, getMappings()),
  };
};

export const createMysqlDataGraphStorage = (
  options: MysqlDataGraphStorageOptions,
): MysqlDataGraphStorage => prepareMysqlDataGraphStorage(options).storage;
