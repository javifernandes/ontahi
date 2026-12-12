import { createEntityRef, entity, field, type RelationshipFact } from '@ontahi/core';
import { expect, it } from 'vitest';

import { createLocalStorage } from './local-storage.js';

const Project = entity('Project', { id: field.id(), title: field.string() });
const Counter = entity('Counter', { id: field.id(), value: field.number() });
const data = {
  Project: [{ id: 'p', title: 'Ontahí' }],
  Counter: [{ id: 'c', value: 2 }],
};
const registrations = [{ definition: Project }, { definition: Counter }];
const memoryStorage = () => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
};

it('stores arbitrary entities in one versioned application snapshot by default', () => {
  const storage = memoryStorage();
  const options = { storage, namespace: 'test' };
  createLocalStorage(options).save(registrations, { dataset: data, relationships: [] });
  expect([...storage.values.keys()]).toEqual(['test:application']);
  expect(createLocalStorage(options).load(registrations)).toEqual({
    dataset: data,
    relationships: [],
  });
});

it('uses host overrides before declarations, then falls back to the layout', () => {
  const storage = memoryStorage();
  const persistence = createLocalStorage({
    storage,
    namespace: 'test',
    layout: 'entity',
    entities: { Project: 'application' },
  });
  const entities = [
    { definition: Project, storage: { placement: 'entity' as const } },
    { definition: Counter },
  ];
  persistence.save(entities, { dataset: data, relationships: [] });
  expect([...storage.values.keys()]).toEqual(['test:application', 'test:entity:Counter']);
  expect(persistence.load(entities)).toEqual({ dataset: data, relationships: [] });
  const declaredStorage = memoryStorage();
  const declared = createLocalStorage({
    storage: declaredStorage,
    namespace: 'declared',
  });
  declared.save(entities, { dataset: data, relationships: [] });
  expect([...declaredStorage.values.keys()]).toEqual([
    'declared:entity:Project',
    'declared:application',
  ]);
  expect(declared.load(entities)).toEqual({ dataset: data, relationships: [] });
});

it('rejects invalid persisted records according to their declared entity fields', () => {
  const storage = memoryStorage();
  const persistence = createLocalStorage({ storage, namespace: 'test' });
  storage.setItem(
    'test:application',
    JSON.stringify({
      version: 1,
      entities: { Counter: [{ id: 'c', value: 'two' }] },
    }),
  );
  expect(() => persistence.load(registrations)).toThrow('Invalid persisted rows for Counter');
});

it('validates lowered references and omits absent optional fields', async () => {
  const Task = entity('Task', {
    id: field.id(),
    project: field.ref(Project),
    note: field.optional(field.string()),
  });
  const entities = [...registrations, { definition: Task }];
  const persistence = createLocalStorage({
    storage: memoryStorage(),
    namespace: 'links',
  });
  persistence.save(entities, {
    dataset: { ...data, Task: [{ id: 't', project: 'p', note: undefined }] },
    relationships: [],
  });
  expect((await persistence.load(entities)).dataset.Task).toEqual([{ id: 't', project: 'p' }]);
});

it('persists many-to-many links and rejects dangling facts before changing the snapshot', () => {
  const Tag = entity('SnapshotTag', { id: field.id() }).manyToMany('projects', Project);
  const entities = [...registrations, { definition: Tag }];
  const storage = memoryStorage();
  const options = { storage, namespace: 'relations', layout: 'entity' as const };
  const link: RelationshipFact = {
    relation: {
      sourceEntityName: Tag.name,
      targetEntityName: Project.name,
      relationName: 'projects',
      cardinality: 'many-to-many',
    },
    source: createEntityRef(Tag, { id: 't' }),
    target: createEntityRef(Project, { id: 'p' }),
  };
  const snapshot = { dataset: { ...data, SnapshotTag: [{ id: 't' }] }, relationships: [link] };
  createLocalStorage(options).save(entities, snapshot);
  expect(createLocalStorage(options).load(entities)).toEqual(snapshot);
  expect(() =>
    createLocalStorage(options).save(entities, {
      ...snapshot,
      dataset: { ...snapshot.dataset, Project: [] },
    }),
  ).toThrow('missing endpoint');
  expect(createLocalStorage(options).load(entities)).toEqual(snapshot);
});

it('rejects a link if a field transform changes the persisted endpoint identity', () => {
  const Source = entity('TrimmedSource', { code: field.string({ trim: true }) })
    .locators({ byCode: 'code' })
    .identity('byCode')
    .manyToMany('projects', Project);
  const entities = [{ definition: Source }, { definition: Project }];
  const storage = memoryStorage();
  const persistence = createLocalStorage({ storage, namespace: 'trimmed' });
  const snapshot = {
    dataset: { TrimmedSource: [{ code: ' s ' }], Project: data.Project },
    relationships: [
      {
        relation: {
          sourceEntityName: Source.name,
          targetEntityName: Project.name,
          relationName: 'projects',
          cardinality: 'many-to-many' as const,
        },
        source: createEntityRef(Source, { code: ' s ' }),
        target: createEntityRef(Project, { id: 'p' }),
      },
    ],
  };
  expect(() => persistence.save(entities, snapshot)).toThrow('missing endpoint');
  expect(storage.values.size).toBe(0);
  const normalized = {
    ...snapshot,
    relationships: [
      {
        ...snapshot.relationships[0]!,
        source: createEntityRef(Source, { code: 's' }),
      },
    ],
  };
  persistence.save(entities, normalized);
  expect(persistence.load(entities)).toEqual({
    ...normalized,
    dataset: { ...normalized.dataset, TrimmedSource: [{ code: 's' }] },
  });
});
