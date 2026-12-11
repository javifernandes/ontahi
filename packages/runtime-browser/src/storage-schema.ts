import { graphSchema, type AnyEntityDefinition } from '@ontahi/core';
import { safeParseUnknownGraphSchema } from '@ontahi/core/runtime/operation-host';
import { isJsonValue } from '@ontahi/core/value/json';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const validateRows = (definition: AnyEntityDefinition, rows: unknown) => {
  const fields = Object.fromEntries(
    Object.entries(definition.fields).filter(([, field]) => !field.derived),
  );
  const result = safeParseUnknownGraphSchema(graphSchema.array(graphSchema.object(fields)), rows);
  if (!result.success || !Array.isArray(rows) || !rows.every(isRecord) || !isJsonValue(rows))
    throw new Error(`Invalid persisted rows for ${definition.name}`);
  return rows;
};
