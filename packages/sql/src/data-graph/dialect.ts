import type { AnyEntityDefinition } from '@ontahi/core';

export type SqlDialect = {
  quoteIdentifier: (identifier: string) => string;
  placeholder: (index: number) => string;
  encodeSelectionValue?: (entity: AnyEntityDefinition, field: string, value: unknown) => unknown;
  countExpression: string;
  order: (expression: string, direction: 'asc' | 'desc', nulls: 'first' | 'last') => string;
};
