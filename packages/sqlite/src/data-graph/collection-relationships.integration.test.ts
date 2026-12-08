import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createEntityRef,
  entity,
  field,
  mapEntity,
  mapRelation,
  query,
  relationConstraint,
  relationship,
  relationshipSet,
  selection,
  type OrderedRelationshipPlacement,
  type RelationshipDelta,
  type RelationshipCommandResult,
} from '@ontahi/core';
import { Effect } from 'effect';
import { describe, expect, it } from 'vitest';

import {
  createSqliteDataGraphRuntime,
  sqliteMapping,
  type SqliteDataGraphDatabase,
} from './index.js';

type Database = SqliteDataGraphDatabase & { close(): void };
const sqlite = process.getBuiltinModule('node:sqlite') as
  | { DatabaseSync: new (filename: string) => Database }
  | undefined;

const Tag = entity('Tag', {
  id: field.id(),
  label: field.string(),
  enabled: field.boolean(),
})
  .locators({ refById: 'id', refByLabel: 'label' })
  .identity('refById');
const Task = entity('Task', { id: field.id() }).manyToMany('tags', Tag, {
  constraints: [
    relationConstraint.target(Tag, row => row.enabled.eq(true), {
      code: 'disabled',
      message: 'Tag disabled.',
    }),
  ],
});
mapRelation(Task, 'tags', {
  type: 'many-to-many',
  from: 'tasks.id',
  to: 'tags.id',
  through: { table: 'task_tags', fromColumn: 'task_id', toColumn: 'tag_id' },
});
const ListBase = entity('List', { id: field.id() });
const Item = entity('Item', { id: field.id(), list: field.ref(ListBase) });
const List = ListBase.hasMany('items', Item, { via: 'list', ordered: true });
mapEntity(List).toTable('lists');
mapEntity(Item).toTable('items', { list: 'list_id' });
mapRelation(List, 'items', {
  type: 'one-to-many',
  from: 'lists.id',
  to: 'items.list_id',
  orderBy: 'items.position',
});
const mappings = [
  sqliteMapping({ entity: Task, table: 'tasks', columns: { id: 'id' } }),
  sqliteMapping({
    entity: Tag,
    table: 'tags',
    columns: { id: 'id', label: 'label', enabled: 'enabled' },
  }),
  sqliteMapping({ entity: List, table: 'lists', columns: { id: 'id' } }),
  sqliteMapping({ entity: Item, table: 'items', columns: { id: 'id', list: 'list_id' } }),
];
const runtimeFor = (database: SqliteDataGraphDatabase) =>
  createSqliteDataGraphRuntime({ database, mappings });
type Fixture = { database: Database; runtime: ReturnType<typeof runtimeFor>; filename: string };
const withDatabase = async (test: (fixture: Fixture) => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-collections-'));
  const filename = join(dir, 'graph.sqlite');
  const database = new sqlite!.DatabaseSync(filename);
  try {
    database.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE tasks (id TEXT PRIMARY KEY);
      CREATE TABLE tags (id TEXT PRIMARY KEY, label TEXT UNIQUE NOT NULL, enabled INTEGER NOT NULL);
      CREATE TABLE task_tags (
        task_id TEXT NOT NULL REFERENCES tasks(id), tag_id TEXT NOT NULL REFERENCES tags(id),
        PRIMARY KEY (task_id, tag_id)
      );
      CREATE TABLE lists (id TEXT PRIMARY KEY);
      CREATE TABLE items (
        id TEXT PRIMARY KEY, list_id TEXT NOT NULL REFERENCES lists(id), position INTEGER NOT NULL,
        UNIQUE (list_id, position)
      );
      INSERT INTO tasks VALUES ('t1'), ('t2');
      INSERT INTO tags VALUES ('a', 'alpha', 1), ('b', 'beta', 1), ('c', 'disabled', 0);
      INSERT INTO lists VALUES ('l1'), ('l2');
      INSERT INTO items VALUES ('i1', 'l1', 1), ('i2', 'l1', 2), ('i3', 'l1', 3), ('other', 'l2', 1);
    `);
    await test({ database, runtime: runtimeFor(database), filename });
  } finally {
    database.close();
    await rm(dir, { recursive: true, force: true });
  }
};

const t1 = createEntityRef(Task, { id: 't1' });
const t2 = createEntityRef(Task, { id: 't2' });
const a = createEntityRef(Tag, { id: 'a' });
const b = createEntityRef(Tag, { id: 'b' });
const edges = relationshipSet(Task, 'tags', t1);
const link = edges.add(a);
const edge = (source: typeof t1, target: typeof a) => ({ relation: link.relation, source, target });
const delta = (added: RelationshipDelta['added'], removed: RelationshipDelta['removed']) => ({
  status: 'applied',
  delta: { added, removed },
});

const list = createEntityRef(List, { id: 'l1' });
const item = (id: string) => createEntityRef(Item, { id });
const move = (id: string, position: OrderedRelationshipPlacement) =>
  relationship(List, 'items', list).move(item(id), position);
const itemOrder = (database: Database) =>
  database.prepare('SELECT id, position FROM items WHERE list_id = ? ORDER BY position').all('l1');
const originalOrder = [
  { id: 'i1', position: 1 },
  { id: 'i2', position: 2 },
  { id: 'i3', position: 3 },
];
const movedOrder = [
  { id: 'i3', position: 1 },
  { id: 'i1', position: 2 },
  { id: 'i2', position: 3 },
];
const moved = (result: RelationshipCommandResult) => {
  if (result.status !== 'applied' || !('moved' in result.delta))
    throw new TypeError('Expected an applied ordered Relationship Command.');
  return result.delta;
};

describe.skipIf(!sqlite)('SQLite collection Relationship Commands', () => {
  it('adds and removes exact edges for selections and alternate Refs, with idempotent retries', () =>
    withDatabase(async ({ runtime }) => {
      const run = (command: typeof link) =>
        Effect.runPromise(runtime.runManyToManyRelationshipCommand(command));
      const bulk = relationshipSet(
        Task,
        'tags',
        selection(Task, row => row.id.in(['t1', 't2'])),
      ).add(selection(Tag, row => row.enabled.eq(true)));
      await expect(run(bulk)).resolves.toEqual(
        delta([edge(t1, a), edge(t1, b), edge(t2, a), edge(t2, b)], []),
      );
      await expect(run(bulk)).resolves.toEqual(delta([], []));
      const remove = edges.remove(createEntityRef(Tag, { label: 'alpha' }));
      await expect(run(remove)).resolves.toEqual(delta([], [edge(t1, a)]));
      await expect(run(remove)).resolves.toEqual(delta([], []));
      const rows = await Effect.runPromise(
        runtime.run(
          query(Task)
            .include(row => ({ tags: row.tags.orderBy(tag => tag.id) }))
            .orderBy(row => row.id),
          undefined,
        ),
      );
      expect(rows.map(row => row.tags.map(tag => tag.id))).toEqual([['b'], ['a', 'b']]);
    }));

  it('rejects missing explicit endpoints and ineligible participants without adding partial edges', () =>
    withDatabase(async ({ database, runtime }) => {
      const run = (command: typeof link) =>
        Effect.runPromise(Effect.either(runtime.runManyToManyRelationshipCommand(command)));
      await expect(
        run({
          ...link,
          targets: {
            entityName: Tag.name,
            selection: { kind: 'references', refs: [a, createEntityRef(Tag, { id: 'missing' })] },
          },
        }),
      ).resolves.toMatchObject({ _tag: 'Left', left: { reason: 'cardinality_mismatch' } });
      await expect(
        run(edges.add(selection(Tag, row => row.id.in(['a', 'c'])))),
      ).resolves.toMatchObject({
        _tag: 'Left',
        left: { reason: 'relation_constraint_rejected', rejection: { code: 'disabled' } },
      });
      expect(database.prepare('SELECT * FROM task_tags').all()).toEqual([]);
    }));

  it('rolls back earlier edges when a later insert fails inside a caught command', () =>
    withDatabase(async ({ database, runtime }) => {
      database.exec(`
        CREATE TRIGGER reject_tag BEFORE INSERT ON task_tags
        WHEN NEW.tag_id = 'b'
        BEGIN SELECT RAISE(ABORT, 'edge rejected'); END;
      `);
      const command = edges.add(selection(Tag, row => row.enabled.eq(true)));
      const result = await Effect.runPromise(
        runtime.transaction(tx => Effect.either(tx.runManyToManyRelationshipCommand(command))),
      );
      expect(result).toMatchObject({ _tag: 'Left', left: { reason: 'execution_failed' } });
      expect(database.prepare('SELECT * FROM task_tags').all()).toEqual([]);
    }));

  it('moves members under a unique index and returns exact neighbors, including no-op moves', () =>
    withDatabase(async ({ database, runtime }) => {
      const run = (command: ReturnType<typeof move>) =>
        Effect.runPromise(runtime.runOrderedRelationshipCommand(command)).then(moved);
      const command = move('i3', { at: 'start' });
      await expect(
        run({
          ...command,
          precondition: { position: { before: null, after: item('i2') } },
        }),
      ).resolves.toEqual({
        added: [],
        removed: [],
        moved: [
          {
            relation: command.relation,
            source: list,
            member: item('i3'),
            from: { before: null, after: item('i2') },
            to: { before: item('i1'), after: null },
          },
        ],
      });
      expect(itemOrder(database)).toEqual(movedOrder);
      await expect(run(command)).resolves.toEqual({ added: [], removed: [], moved: [] });
      await expect(run(move('i3', { after: item('i2') }))).resolves.toMatchObject({
        moved: [{ to: { before: null, after: item('i2') } }],
      });
      expect(itemOrder(database)).toEqual(originalOrder);
      await expect(run(move('i2', { before: item('i2') }))).resolves.toEqual({
        added: [],
        removed: [],
        moved: [],
      });
      await expect(run(move('i3', { before: item('i1') }))).resolves.toMatchObject({
        moved: [{ to: { before: item('i1'), after: null } }],
      });
      expect(itemOrder(database)).toEqual(movedOrder);
      expect(
        database.prepare('SELECT id, position FROM items WHERE list_id = ?').all('l2'),
      ).toEqual([{ id: 'other', position: 1 }]);
    }));

  it('fails or skips stale position preconditions across two connections and rejects foreign anchors', () =>
    withDatabase(async ({ database, runtime, filename }) => {
      const second = new sqlite!.DatabaseSync(filename);
      try {
        const other = runtimeFor(second);
        await Effect.runPromise(other.runOrderedRelationshipCommand(move('i3', { at: 'start' })));
        const command = move('i1', { at: 'end' });
        const position = { before: item('i2'), after: null };
        const run = (command: ReturnType<typeof move>) =>
          Effect.runPromise(Effect.either(runtime.runOrderedRelationshipCommand(command)));
        await expect(run({ ...command, precondition: { position } })).resolves.toMatchObject({
          _tag: 'Left',
          left: { reason: 'relationship_precondition_failed' },
        });
        await expect(
          run({ ...command, precondition: { position, onMismatch: 'skip' } }),
        ).resolves.toMatchObject({
          _tag: 'Right',
          right: { status: 'not-applied' },
        });
        await expect(run(move('i1', { before: item('other') }))).resolves.toMatchObject({
          _tag: 'Left',
          left: { rejection: { code: 'ordered_relationship_anchor_not_in_relation' } },
        });
        expect(itemOrder(database)).toEqual(movedOrder);
      } finally {
        second.close();
      }
    }));

  it('restores all positions when a write fails and the enclosing transaction continues', () =>
    withDatabase(async ({ database, runtime }) => {
      database.exec(`
        CREATE TRIGGER reject_final_position BEFORE UPDATE OF position ON items
        WHEN OLD.position > 3 AND NEW.position = 2
        BEGIN SELECT RAISE(ABORT, 'position rejected'); END;
      `);
      await Effect.runPromise(
        runtime.transaction(tx =>
          Effect.gen(function* () {
            const result = yield* Effect.either(
              tx.runOrderedRelationshipCommand(move('i3', { at: 'start' })),
            );
            expect(result).toMatchObject({ _tag: 'Left', left: { reason: 'execution_failed' } });
            expect(itemOrder(database)).toEqual(originalOrder);
            expect(yield* tx.runManyToManyRelationshipCommand(link)).toEqual(
              delta([edge(t1, a)], []),
            );
          }),
        ),
      );
      expect(itemOrder(database)).toEqual(originalOrder);
      expect(database.prepare('SELECT * FROM task_tags').all()).toEqual([
        { task_id: 't1', tag_id: 'a' },
      ]);
    }));
});
