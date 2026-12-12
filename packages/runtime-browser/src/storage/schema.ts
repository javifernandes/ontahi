import {
  createEntityIdentityRef,
  graphSchema,
  isRelationshipFact,
  normalizeEntityRef,
  type AnyEntityDefinition,
  type InMemoryDataset,
  type RelationshipFact,
} from '@ontahi/core';
import {
  liftEntityReferenceRecord,
  lowerEntityReferenceRecord,
  safeParseUnknownGraphSchema,
} from '@ontahi/core/runtime/operation-host';
import { isJsonValue } from '@ontahi/core/value/json';

import type { BrowserEntityRegistration } from './contracts.js';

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

export const validateRelationshipFacts = (
  entities: readonly BrowserEntityRegistration[],
  dataset: InMemoryDataset,
  facts: unknown,
): RelationshipFact[] => {
  if (!Array.isArray(facts) || !facts.every(isRelationshipFact))
    throw new Error('Invalid browser relationship facts');
  if (!facts.length) return facts;

  const definitions = new Map(entities.map(({ definition }) => [definition.name, definition]));
  const locators = new Set<string>();
  for (const definition of definitions.values()) {
    for (const row of dataset[definition.name] ?? []) {
      const ref = createEntityIdentityRef(definition, row);
      if (ref) locators.add(normalizeEntityRef(ref));
    }
  }
  for (const { relation, source, target } of facts) {
    const definition = definitions.get(source.entityName);
    const declaration =
      'relationName' in relation ? definition?.relations[relation.relationName] : undefined;
    if (declaration?.relationKind !== 'manyToMany' || declaration.target.name !== target.entityName)
      throw new Error(
        `Browser relationship is not declared for ${source.entityName} and ${target.entityName}`,
      );
    if (!locators.has(normalizeEntityRef(source)) || !locators.has(normalizeEntityRef(target)))
      throw new Error(
        `Browser relationship has a missing endpoint: ${source.entityName} → ${target.entityName}`,
      );
  }
  return facts;
};
