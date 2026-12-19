import {
  getEntityReferenceIdentity,
  isReferenceFieldDefinition,
  type AnyEntityDefinition,
} from '@ontahi/core';
import type { SqlDialect } from '@ontahi/sql';

export type SqliteGraphParameter = string | number | null;
export type SqliteDataGraphDatabase = {
  readonly isTransaction?: boolean;
  exec(sql: string): void;
  prepare(sql: string): {
    all(...parameters: SqliteGraphParameter[]): unknown[];
    run(...parameters: SqliteGraphParameter[]): { changes: number | bigint };
  };
};

export const encodeSqliteFieldValue = (
  entity: AnyEntityDefinition,
  field: string,
  value: unknown,
) => (entity.fields[field]?.fieldType === 'json' && value !== null ? JSON.stringify(value) : value);

export const sqliteDialect: SqlDialect = {
  quoteIdentifier: identifier => `"${identifier.replaceAll('"', '""')}"`,
  placeholder: () => '?',
  encodeSelectionValue: encodeSqliteFieldValue,
  countExpression: 'COUNT(*)',
  order: (expression, direction, nulls) =>
    `${expression} ${direction.toUpperCase()} NULLS ${nulls.toUpperCase()}`,
};

export const sqliteParameter = (value: unknown): SqliteGraphParameter => {
  if (value === null || typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  throw new TypeError(
    'SQLite Data Graph expects a finite number, string, boolean, or null parameter.',
  );
};

export const normalizeSqliteRow = (
  entity: AnyEntityDefinition,
  row: Record<string, unknown>,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(row).map(([name, value]) => {
      const field = entity.fields[name];
      if (value == null || !field) return [name, value];
      const storedField = isReferenceFieldDefinition(field)
        ? field.target.fields[getEntityReferenceIdentity(field.target).field]
        : field;
      if (storedField?.fieldType === 'boolean') {
        if (value !== 0 && value !== 1)
          throw new TypeError(`Invalid SQLite boolean for ${entity.name}.${name}.`);
        return [name, value === 1];
      }
      if (field.fieldType === 'json') {
        if (typeof value !== 'string')
          throw new TypeError(`Expected SQLite JSON text for ${entity.name}.${name}.`);
        return [name, JSON.parse(value) as unknown];
      }
      if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value))) {
        throw new TypeError(`Unsupported SQLite value for ${entity.name}.${name}.`);
      }
      return [name, value];
    }),
  );
