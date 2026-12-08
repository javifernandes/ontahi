import {
  createEntityIdentityRef,
  selectionReferences,
  type AnyEntityRef,
  type SelectionExpression,
} from '@ontahi/core';
import { createSqlQueryCompiler, type SqlEntityMapping } from '@ontahi/sql';

import { SqliteDataGraphError } from './command.js';
import {
  normalizeSqliteRow,
  sqliteDialect,
  sqliteParameter,
  type SqliteDataGraphDatabase,
} from './database.js';

const { quoteIdentifier: quote } = sqliteDialect;
const { compileSelection } = createSqlQueryCompiler(sqliteDialect);

export const relationshipSelection = (
  mapping: SqlEntityMapping,
  selection: SelectionExpression,
) => {
  const values: unknown[] = [];
  const where = compileSelection(selection, mapping, values);
  return { where, parameters: values.map(sqliteParameter) };
};

export const selectRelationshipRows = (
  database: SqliteDataGraphDatabase,
  mapping: SqlEntityMapping,
  selection: SelectionExpression,
  options?: { limit?: 2; orderBy?: readonly string[] },
) => {
  const { where, parameters } = relationshipSelection(mapping, selection);
  const columns = Object.entries(mapping.columns).map(
    ([field, column]) => `${quote(column)} AS ${quote(field)}`,
  );
  const table = quote(mapping.table);
  const order = options?.orderBy?.length
    ? ` ORDER BY ${options.orderBy.map(column => `${table}.${quote(column)}`).join(', ')}`
    : '';
  const limit = options?.limit ? ' LIMIT 2' : '';
  const rows = database
    .prepare(`SELECT ${columns.join(', ')} FROM ${table} WHERE ${where}${order}${limit}`)
    .all(...parameters) as Record<string, unknown>[];
  return rows.map(row => normalizeSqliteRow(mapping.entity, row));
};

export const selectRelationshipRef = (
  database: SqliteDataGraphDatabase,
  mapping: SqlEntityMapping,
  ref: AnyEntityRef,
) => {
  if (ref.entityName !== mapping.entity.name || !Object.keys(ref.locator).length)
    throw new SqliteDataGraphError('Invalid SQLite Relation endpoint Ref.', 'invalid_command');
  return selectRelationshipRows(database, mapping, selectionReferences([ref]), { limit: 2 });
};

export const relationshipIdentity = (mapping: SqlEntityMapping, row: Record<string, unknown>) => {
  const ref = createEntityIdentityRef(mapping.entity, row);
  if (!ref)
    throw new SqliteDataGraphError(
      `Cannot materialize SQLite identity for ${mapping.entity.name}.`,
      'invalid_command',
    );
  return ref;
};
