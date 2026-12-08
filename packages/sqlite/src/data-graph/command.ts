import {
  liftEntityReferenceRecord,
  lowerEntityReferenceRecord,
  type GraphCommandSpec,
} from '@ontahi/core';
import { createSqlQueryCompiler, type SqlEntityMapping } from '@ontahi/sql';

import {
  normalizeSqliteRow,
  sqliteDialect,
  sqliteParameter,
  type SqliteDataGraphDatabase,
} from './database.js';

export class SqliteDataGraphError extends Error {
  readonly _tag = 'SqliteDataGraphError';
  constructor(
    message: string,
    readonly reason:
      | 'invalid_command'
      | 'execution_failed'
      | 'cardinality_mismatch'
      | 'entity_mutation_condition_not_met',
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'SqliteDataGraphError';
  }
}

const { quoteIdentifier } = sqliteDialect;
const { compileSelection } = createSqlQueryCompiler(sqliteDialect);
const invalid = (message: string) => new SqliteDataGraphError(message, 'invalid_command');

export const runSqliteCommand = <TResult>(
  database: SqliteDataGraphDatabase,
  mapping: SqlEntityMapping,
  command: GraphCommandSpec<any, any, TResult>,
): TResult => {
  const { root, operation, returning, cardinality } = command;
  if (operation === 'insert_many') {
    if (!Array.isArray(command.payload) || command.payload.length === 0)
      throw invalid('SQLite insert_many requires at least one record.');
    if (cardinality === 'one' && command.payload.length !== 1)
      throw new SqliteDataGraphError(
        'Expected exactly one inserted SQLite row.',
        'cardinality_mismatch',
      );
    const rows = command.payload.map(payload =>
      runSqliteCommand(database, mapping, {
        ...command,
        operation: 'insert',
        payload,
        cardinality: 'one',
      }),
    );
    return (returning ? (cardinality === 'one' ? rows[0] : rows) : undefined) as TResult;
  }
  const table = quoteIdentifier(mapping.table);
  const column = (field: string) => {
    if (!Object.prototype.hasOwnProperty.call(mapping.columns, field))
      throw invalid(`SQLite command requires a stored field: ${root.name}.${field}.`);
    return quoteIdentifier(mapping.columns[field]!);
  };
  const returningSql = returning?.length
    ? ` RETURNING ${returning.map(field => `${column(field)} AS ${quoteIdentifier(field)}`).join(', ')}`
    : '';
  const payload = () => {
    if (!command.payload || typeof command.payload !== 'object' || Array.isArray(command.payload))
      throw invalid('SQLite command requires a single record payload.');
    const row = lowerEntityReferenceRecord(root, command.payload);
    return Object.entries(row).map(
      ([field, value]) =>
        [
          column(field),
          root.fields[field]?.fieldType === 'json' && value !== null
            ? JSON.stringify(value)
            : value,
        ] as const,
    );
  };
  let statement: string;
  let values: unknown[];
  if (operation === 'insert') {
    const fields = payload();
    values = fields.map(([, value]) => value);
    statement = fields.length
      ? `INSERT INTO ${table} (${fields.map(([name]) => name).join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`
      : `INSERT INTO ${table} DEFAULT VALUES`;
  } else if (operation === 'update' || operation === 'delete') {
    const selectionValues: unknown[] = [];
    const selection = compileSelection(command.selection, mapping, selectionValues);
    const where =
      cardinality === 'one'
        ? `(${selection}) AND (SELECT COUNT(*) FROM ${table} WHERE ${selection}) = 1`
        : selection;
    const fields = operation === 'update' ? payload() : [];
    if (operation === 'update' && fields.length === 0)
      throw invalid('SQLite update requires at least one assignment.');
    statement =
      operation === 'delete'
        ? `DELETE FROM ${table} WHERE ${where}`
        : `UPDATE ${table} SET ${fields.map(([name]) => `${name} = ?`).join(', ')} WHERE ${where}`;
    values = [...fields.map(([, value]) => value), ...selectionValues];
    if (cardinality === 'one') values.push(...selectionValues);
  } else {
    throw invalid(`SQLite Data Graph does not support ${operation} in this slice.`);
  }
  const prepared = database.prepare(statement + returningSql);
  const parameters = values.map(sqliteParameter);
  const rows = returningSql ? prepared.all(...parameters) : [];
  const changed = returningSql ? rows.length : Number(prepared.run(...parameters).changes);
  if (cardinality === 'one' && changed !== 1) {
    throw new SqliteDataGraphError(
      `Expected exactly one affected SQLite row, got ${changed}.`,
      'cardinality_mismatch',
    );
  }
  if (!returningSql) return undefined as TResult;
  const materialized = rows.map(row =>
    liftEntityReferenceRecord(root, normalizeSqliteRow(root, row as Record<string, unknown>)),
  );
  return (cardinality === 'one' ? materialized[0] : materialized) as TResult;
};
