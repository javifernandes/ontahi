import { entity, field } from '@ontahi/core';
import { expect, it } from 'vitest';

import { createLocalStoragePersistence } from './local-storage.js';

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
  createLocalStoragePersistence(options).save(registrations, data);
  expect([...storage.values.keys()]).toEqual(['test:application']);
  expect(createLocalStoragePersistence(options).load(registrations)).toEqual(data);
});

it('uses host overrides before declarations, then falls back to the layout', () => {
  const storage = memoryStorage();
  const persistence = createLocalStoragePersistence({
    storage,
    namespace: 'test',
    layout: 'entity',
    entities: { Project: 'application' },
  });
  const entities = [
    { definition: Project, storage: { placement: 'entity' as const } },
    { definition: Counter },
  ];
  persistence.save(entities, data);
  expect([...storage.values.keys()]).toEqual(['test:application', 'test:entity:Counter']);
  expect(persistence.load(entities)).toEqual(data);
  const declaredStorage = memoryStorage();
  const declared = createLocalStoragePersistence({
    storage: declaredStorage,
    namespace: 'declared',
  });
  declared.save(entities, data);
  expect([...declaredStorage.values.keys()]).toEqual([
    'declared:entity:Project',
    'declared:application',
  ]);
  expect(declared.load(entities)).toEqual(data);
});

it('rejects invalid persisted records according to their declared entity fields', () => {
  const storage = memoryStorage();
  const persistence = createLocalStoragePersistence({ storage, namespace: 'test' });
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
  const persistence = createLocalStoragePersistence({
    storage: memoryStorage(),
    namespace: 'links',
  });
  persistence.save(entities, { ...data, Task: [{ id: 't', project: 'p', note: undefined }] });
  expect((await persistence.load(entities)).Task).toEqual([{ id: 't', project: 'p' }]);
});
