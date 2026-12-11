import { graphSchema, type AnyEntityDefinition } from '@ontahi/core';
import {
  liftEntityReferenceRecord,
  lowerEntityReferenceRecord,
  safeParseUnknownGraphSchema,
} from '@ontahi/core/runtime/operation-host';
import { isJsonValue } from '@ontahi/core/value/json';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const validateRows = (definition: AnyEntityDefinition, rows: unknown) => {
  const fields = Object.fromEntries(
    Object.entries(definition.fields).filter(([, field]) => !field.derived),
  );
  if (!Array.isArray(rows) || !rows.every(isRecord))
    throw new Error(`Invalid persisted rows for ${definition.name}`);
  const definedRows = rows.map(row =>
    Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)),
  );
  if (!isJsonValue(definedRows)) throw new Error(`Invalid persisted rows for ${definition.name}`);
  const result = safeParseUnknownGraphSchema(
    graphSchema.array(graphSchema.object(fields)),
    definedRows.map(row => liftEntityReferenceRecord(definition, row)),
  );
  if (!result.success || !Array.isArray(result.data) || !result.data.every(isRecord))
    throw new Error(`Invalid persisted rows for ${definition.name}`);
  const normalized = result.data.map(row => lowerEntityReferenceRecord(definition, row));
  if (!isJsonValue(normalized)) throw new Error(`Invalid persisted rows for ${definition.name}`);
  return normalized;
};
