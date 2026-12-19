import {
  type TransactionalEventAcceptance,
  createRelationAwareReflectedEntityDataReader,
  createRuntimeReflectedRelatedEntityDataReader,
  describeReflectedEntityDisplay,
  isDerivedFieldDefinition,
  type DataGraphDefaultStorage,
  type ReflectedEntityDataQuery,
} from '@ontahi/core';
import {
  createSqlDerivedFieldCompiler,
  inferSqlMappings,
  type SqlDataGraphMappingOverrides,
  type SqlDataGraphNaming,
  type SqlEntityMapping,
} from '@ontahi/sql';
import { Effect } from 'effect';

import {
  encodeSqliteFieldValue,
  normalizeSqliteRow,
  sqliteDialect,
  sqliteParameter,
  type SqliteDataGraphDatabase,
} from './database.js';
import {
  connectionLock,
  createSqliteDataGraphRuntime,
  type SqliteTransactionDataGraphRuntime,
} from './runtime.js';

const quote = sqliteDialect.quoteIdentifier;
const compileDerived = createSqlDerivedFieldCompiler(sqliteDialect);

const reflect = (
  database: SqliteDataGraphDatabase,
  mapping: SqlEntityMapping,
  query: ReflectedEntityDataQuery,
) => {
  const { entity } = mapping;
  const fields = Object.entries(entity.fields).flatMap(([field, definition]) => {
    if (!isDerivedFieldDefinition(definition))
      return [{ field, definition, sql: quote(mapping.columns[field]!) }];
    const program = definition.derived.expression;
    return program ? [{ field, definition, sql: compileDerived(entity, mapping, program) }] : [];
  });
  const display = describeReflectedEntityDisplay(entity);
  const table = quote(mapping.table);
  const filters: string[] = [];
  const values: unknown[] = [];
  const search = query.search?.trim();
  const searchable = (type: string) => type === 'string' || type === 'enum';
  if (search) {
    const columns = fields.filter(
      ({ field, definition }) =>
        searchable(definition.fieldType) &&
        (!display?.search?.length || display.search.includes(field)),
    );
    filters.push(
      columns.length
        ? `(${columns.map(({ sql }) => `instr(lower(${sql}), lower(?)) > 0`).join(' OR ')})`
        : '0',
    );
    values.push(...columns.map(() => search));
  }
  for (const filter of query.filters ?? []) {
    const column = fields.find(({ field }) => field === filter.field);
    if (!column) throw new Error(`Unknown SQLite reflected field ${entity.name}.${filter.field}.`);
    const { sql, definition } = column;
    if (filter.operator === 'isNull') {
      filters.push(`${sql} IS NULL`);
    } else if (filter.operator === 'in') {
      const members = filter.values ?? [];
      filters.push(members.length ? `${sql} IN (${members.map(() => '?').join(', ')})` : '0');
      values.push(...members.map(value => encodeSqliteFieldValue(entity, filter.field, value)));
    } else {
      const raw = filter.value?.trim();
      if (!raw) continue;
      if (filter.operator === 'contains' && searchable(definition.fieldType)) {
        filters.push(`instr(lower(${sql}), lower(?)) > 0`);
        values.push(raw);
        continue;
      }
      const value =
        definition.fieldType === 'number'
          ? Number(raw)
          : definition.fieldType === 'boolean'
            ? ({ true: true, false: false } as const)[raw.toLowerCase() as 'true' | 'false']
            : raw;
      if (value === undefined || (typeof value === 'number' && !Number.isFinite(value))) {
        filters.push('0');
      } else {
        filters.push(`${sql} = ?`);
        values.push(encodeSqliteFieldValue(entity, filter.field, value));
      }
    }
  }
  const where = filters.length ? ` WHERE ${filters.join(' AND ')}` : '';
  const requested = fields.find(({ field }) => field === query.sort?.field);
  const fallback = ['updatedAt', 'createdAt', 'id']
    .map(name => fields.find(({ field }) => field === name))
    .find(Boolean);
  const sort = requested ?? fallback ?? fields[0];
  const direction = requested
    ? query.sort?.direction === 'desc'
      ? 'desc'
      : 'asc'
    : sort?.field === 'id'
      ? 'asc'
      : 'desc';
  const order = sort
    ? ` ORDER BY ${sqliteDialect.order(sort.sql, direction, direction === 'asc' ? 'first' : 'last')}`
    : '';
  const page = query.page && Number.isSafeInteger(query.page) && query.page > 0 ? query.page : 1;
  const pageSize = [10, 25, 50, 100].find(size => size === query.pageSize) ?? 10;
  const offset = Math.min(Number.MAX_SAFE_INTEGER, (page - 1) * pageSize);
  const parameters = values.map(sqliteParameter);
  const [count] = database
    .prepare(`SELECT COUNT(*) AS count FROM ${table}${where}`)
    .all(...parameters) as { count: number }[];
  const projection = fields.map(({ field, sql }) => `${sql} AS ${quote(field)}`).join(', ');
  const rows = (
    database
      .prepare(`SELECT ${projection} FROM ${table}${where}${order} LIMIT ? OFFSET ?`)
      .all(...parameters, pageSize, offset) as Record<string, unknown>[]
  ).map(row => normalizeSqliteRow(entity, row));
  const totalCount = count!.count;
  return {
    entityName: entity.name,
    columns: fields.map(({ field, definition }) => ({
      field,
      type: definition.fieldType,
      nullable: Boolean(definition.nullable),
      ...(definition.valueType ? { valueType: definition.valueType } : {}),
    })),
    display,
    omittedColumns: Object.entries(entity.fields).flatMap(([field, definition]) =>
      isDerivedFieldDefinition(definition) && !definition.derived.expression
        ? [{ field, column: field, reason: 'Derived field has no SQL expression.' }]
        : [],
    ),
    rows,
    page,
    pageSize,
    totalCount,
    hasPreviousPage: page > 1,
    hasNextPage: offset + rows.length < totalCount,
  };
};

export type SqliteDataGraphStorage = DataGraphDefaultStorage<SqliteTransactionDataGraphRuntime> & {
  kind: 'sqlite';
};

export const createSqliteDataGraphStorage = (options: {
  database: SqliteDataGraphDatabase;
  mappings?: readonly SqlEntityMapping[];
  naming?: SqlDataGraphNaming;
  overrides?: SqlDataGraphMappingOverrides;
  observationIntervalMs?: number;
  atomicEvents?: TransactionalEventAcceptance;
}): SqliteDataGraphStorage => {
  let mappings = options.mappings;
  let entities = mappings?.map(mapping => mapping.entity);
  const getMappings = () => {
    if (!mappings)
      throw new Error(
        'Bind SQLite storage through ontahi({ storage, entities }) or supply explicit mappings.',
      );
    return mappings;
  };
  const getEntities = () => entities ?? getMappings().map(mapping => mapping.entity);
  const createRuntime = () =>
    createSqliteDataGraphRuntime({
      database: options.database,
      mappings: getMappings(),
      observationIntervalMs: options.observationIntervalMs,
      atomicEvents: options.atomicEvents,
    });
  const lock = connectionLock(options.database);
  return {
    kind: 'sqlite',
    graphReadCapabilities: { relationSelections: true },
    bindEntities: declarations => {
      entities = [...declarations];
      mappings = options.mappings ?? inferSqlMappings(declarations, options);
    },
    createRuntime,
    readEntityData: query =>
      createRelationAwareReflectedEntityDataReader({
        entities: getEntities(),
        readEntityData: request =>
          Effect.runPromise(
            lock.withPermits(1)(
              Effect.sync(() => {
                const mapping = getMappings().find(
                  candidate => candidate.entity.name === request.entityName,
                );
                if (!mapping) throw new Error(`Unmapped SQLite Entity ${request.entityName}.`);
                return reflect(options.database, mapping, request);
              }),
            ),
          ),
      }).readEntityData(query),
    readRelatedEntityData: query =>
      createRuntimeReflectedRelatedEntityDataReader({
        createRuntime,
        getEntities,
      }).readRelatedEntityData(query),
  };
};
