import {
  liftEntityReferenceRecord,
  lowerEntityReferenceRecord,
  type GraphCommandSpec,
  type RelationConstraintRejection,
} from '@ontahi/core';
import { createSqlQueryCompiler, type SqlEntityMapping } from '@ontahi/sql';

import {
  encodeSqliteFieldValue,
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
      | 'entity_mutation_condition_not_met'
      | 'relationship_precondition_failed'
      | 'relation_constraint_rejected'
      | 'ordered_relationship_rejected',
    readonly cause?: unknown,
    readonly rejection?: RelationConstraintRejection,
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
  const payload = (input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw invalid('SQLite command requires a record payload.');
    const row = lowerEntityReferenceRecord(root, input as Record<string, unknown>);
    return Object.entries(row).map(
      ([field, value]) => [column(field), encodeSqliteFieldValue(root, field, value)] as const,
    );
  };
  type Statement = { text: string; values: unknown[] };
  const insert = (input: unknown): Statement => {
    const fields = payload(input);
    const names = fields.map(([name]) => name);
    const values = fields.map(([, value]) => value);
    const text = names.length
      ? `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`
      : `INSERT INTO ${table} DEFAULT VALUES`;
    if (operation !== 'upsert') return { text, values };
    const { strategy, conflictOn } = command.upsert ?? {};
    if (strategy !== 'merge' && strategy !== 'ignore')
      throw invalid('SQLite upsert requires a merge or ignore strategy.');
    if (!conflictOn?.length || new Set(conflictOn).size !== conflictOn.length)
      throw invalid('SQLite upsert requires distinct conflict fields.');
    const conflict = conflictOn.map(column);
    if (conflict.some(name => !names.includes(name) || values[names.indexOf(name)] === undefined))
      throw invalid('SQLite upsert payload is missing a conflict field.');
    const resolution =
      strategy === 'ignore'
        ? 'DO NOTHING'
        : `DO UPDATE SET ${names.map(name => `${name} = excluded.${name}`).join(', ')}`;
    return { text: `${text} ON CONFLICT (${conflict.join(', ')}) ${resolution}`, values };
  };
  let statements: Statement[];
  if (operation === 'insert') {
    statements = [insert(command.payload)];
  } else if (operation === 'upsert') {
    const inputs = Array.isArray(command.payload) ? command.payload : [command.payload];
    if (!inputs.length) throw invalid('SQLite upsert requires at least one record.');
    statements = inputs.map(insert);
  } else if (operation === 'update' || operation === 'delete') {
    const selectionValues: unknown[] = [];
    const selection = compileSelection(command.selection, mapping, selectionValues);
    const where =
      cardinality === 'one'
        ? `(${selection}) AND (SELECT COUNT(*) FROM ${table} WHERE ${selection}) = 1`
        : selection;
    const fields = operation === 'update' ? payload(command.payload) : [];
    if (operation === 'update' && fields.length === 0)
      throw invalid('SQLite update requires at least one assignment.');
    const text =
      operation === 'delete'
        ? `DELETE FROM ${table} WHERE ${where}`
        : `UPDATE ${table} SET ${fields.map(([name]) => `${name} = ?`).join(', ')} WHERE ${where}`;
    const values = [...fields.map(([, value]) => value), ...selectionValues];
    if (cardinality === 'one') values.push(...selectionValues);
    statements = [{ text, values }];
  } else {
    throw invalid(`SQLite Data Graph does not support ${operation}.`);
  }
  const rows: unknown[] = [];
  let changed = 0;
  for (const { text, values } of statements) {
    const prepared = database.prepare(text + returningSql);
    const parameters = values.map(sqliteParameter);
    if (returningSql) {
      const returned = prepared.all(...parameters);
      rows.push(...returned);
      changed += returned.length;
    } else {
      changed += Number(prepared.run(...parameters).changes);
    }
  }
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
