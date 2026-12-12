import { type AnyEntityDefinition, type InMemoryDataset } from '@ontahi/core';
import { hasOwn } from '@ontahi/core/value/object';

import type {
  BrowserEntityRegistration,
  BrowserSnapshotStorage,
  StoragePlacement,
} from './contracts.js';
import { isRecord, validateRelationshipFacts, validateRows } from './schema.js';

type LocalStorageOptions = {
  readonly namespace: string;
  readonly layout?: StoragePlacement;
  readonly entities?: Readonly<Record<string, StoragePlacement>>;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
};

export const createLocalStorage = ({
  namespace,
  layout = 'application',
  entities: overrides = {},
  storage = globalThis.localStorage,
}: LocalStorageOptions): BrowserSnapshotStorage => {
  if (!namespace.trim()) throw new Error('A localStorage namespace is required');
  const relationshipsKey = `${namespace}:relationship-facts`;
  const groups = (entities: readonly BrowserEntityRegistration[]) => {
    const partition = new Map<string, AnyEntityDefinition[]>();
    for (const { definition, storage: declaration } of entities) {
      const name = definition.name;
      const placement =
        (hasOwn(overrides, name) ? overrides[name] : undefined) ?? declaration?.placement ?? layout;
      const key =
        placement === 'entity'
          ? `${namespace}:entity:${encodeURIComponent(name)}`
          : `${namespace}:application`;
      const group = partition.get(key) ?? [];
      group.push(definition);
      partition.set(key, group);
    }
    return partition;
  };

  return {
    load: entities => {
      const dataset: InMemoryDataset = Object.create(null);
      for (const [key, definitions] of groups(entities)) {
        const raw = storage.getItem(key);
        const envelope: unknown = raw === null ? { version: 1, entities: {} } : JSON.parse(raw);
        if (!isRecord(envelope) || envelope.version !== 1 || !isRecord(envelope.entities))
          throw new Error(`Invalid localStorage snapshot at ${key}`);
        for (const definition of definitions) {
          const name = definition.name;
          dataset[name] = validateRows(
            definition,
            hasOwn(envelope.entities, name) ? envelope.entities[name] : [],
          );
        }
      }
      const stored = storage.getItem(relationshipsKey);
      const relationships = validateRelationshipFacts(
        entities,
        dataset,
        stored === null ? [] : JSON.parse(stored),
      );
      return { dataset, relationships };
    },
    save: (entities, { dataset, relationships }) => {
      // Validate and encode all partitions before changing any key.
      const normalized: InMemoryDataset = Object.create(null);
      const snapshots = Array.from(groups(entities), ([key, definitions]) => {
        const rows = Object.fromEntries(
          definitions.map(definition => [
            definition.name,
            validateRows(definition, dataset[definition.name] ?? []),
          ]),
        );
        Object.assign(normalized, rows);
        return [key, JSON.stringify({ version: 1, entities: rows })] as const;
      });
      const facts = validateRelationshipFacts(entities, normalized, relationships);
      if (facts.length || storage.getItem(relationshipsKey) !== null)
        snapshots.push([relationshipsKey, JSON.stringify(facts)]);
      const applied: Array<readonly [string, string | null]> = [];
      try {
        for (const [key, snapshot] of snapshots) {
          const previous = storage.getItem(key);
          if (previous === snapshot) continue;
          storage.setItem(key, snapshot);
          applied.push([key, previous]);
        }
      } catch (error) {
        for (const [key, previous] of applied.reverse()) {
          if (previous === null) storage.removeItem(key);
          else storage.setItem(key, previous);
        }
        throw error;
      }
    },
  };
};
