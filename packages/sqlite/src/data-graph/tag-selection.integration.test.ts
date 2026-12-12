import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createEntityRef,
  createInMemoryDataGraphRuntime,
  entity,
  field,
  mapRelation,
  Selection,
} from '@ontahi/core';
import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import {
  createSqliteDataGraphStorage,
  sqliteMapping,
  type SqliteDataGraphDatabase,
} from './index.js';

const sqlite = process.getBuiltinModule('node:sqlite') as
  | { DatabaseSync: new (filename: string) => SqliteDataGraphDatabase & { close(): void } }
  | undefined;

describe.skipIf(!sqlite)('SQLite tag selection', () => {
  it('filters gratitudes by tag in SQL with the same set semantics as in memory', async () => {
    const Gratitude = entity('Gratitude', { id: field.id() });
    const Tag = entity('Tag', { id: field.id(), category: field.string() }).manyToMany(
      'gratitudes',
      Gratitude,
    );
    mapRelation(Tag, 'gratitudes', {
      type: 'many-to-many',
      from: 'tags.id',
      to: 'gratitudes.id',
      through: { table: 'gratitude_tags', fromColumn: 'tag_id', toColumn: 'gratitude_id' },
    });
    const gratitudes = ['g1', 'g2', 'g3', 'g4'].map(id => ({ id }));
    const tags = [
      { id: 't1', category: 'people' },
      { id: 't2', category: 'people' },
      { id: 't3', category: 'places' },
    ];
    const links = [
      { tag: 't1', gratitude: 'g1' },
      { tag: 't2', gratitude: 'g1' },
      { tag: 't1', gratitude: 'g2' },
      { tag: 't3', gratitude: 'g3' },
    ];
    const memory = createInMemoryDataGraphRuntime({
      entities: [Gratitude, Tag],
      dataset: { Gratitude: gratitudes, Tag: tags },
      relationships: links.map(({ tag, gratitude }) => ({
        relation: {
          sourceEntityName: Tag.name,
          targetEntityName: Gratitude.name,
          relationName: 'gratitudes',
          cardinality: 'many-to-many',
        },
        source: createEntityRef(Tag, { id: tag }),
        target: createEntityRef(Gratitude, { id: gratitude }),
      })),
    });
    const category = 'people';
    const read = Selection.where(Tag, tag => tag.category.eq(category))
      .through('gratitudes')
      .toQuery()
      .orderBy(gratitude => gratitude.id.asc());
    const directory = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-tags-'));
    const database = new sqlite!.DatabaseSync(join(directory, 'graph.sqlite'));
    try {
      database.exec(`
        CREATE TABLE gratitudes (id TEXT PRIMARY KEY);
        CREATE TABLE tags (id TEXT PRIMARY KEY, category TEXT NOT NULL);
        CREATE TABLE gratitude_tags (
          tag_id TEXT NOT NULL REFERENCES tags(id),
          gratitude_id TEXT NOT NULL REFERENCES gratitudes(id),
          PRIMARY KEY (tag_id, gratitude_id)
        );
        CREATE INDEX tags_by_category ON tags (category, id);
        CREATE INDEX gratitude_tags_by_gratitude ON gratitude_tags (gratitude_id, tag_id);
      `);
      const insertGratitude = database.prepare('INSERT INTO gratitudes VALUES (?)');
      const insertTag = database.prepare('INSERT INTO tags VALUES (?, ?)');
      const insertLink = database.prepare('INSERT INTO gratitude_tags VALUES (?, ?)');
      for (const { id } of gratitudes) insertGratitude.run(id);
      for (const { id, category } of tags) insertTag.run(id, category);
      for (const { tag, gratitude } of links) insertLink.run(tag, gratitude);
      const prepare = vi.spyOn(database, 'prepare');
      const storage = createSqliteDataGraphStorage({
        database,
        mappings: [
          sqliteMapping({ entity: Gratitude, table: 'gratitudes', columns: { id: 'id' } }),
          sqliteMapping({
            entity: Tag,
            table: 'tags',
            columns: { id: 'id', category: 'category' },
          }),
        ],
      });
      const runtime = storage.createRuntime();
      const expected = await Effect.runPromise(memory.run(read, undefined));
      expect(expected).toEqual([{ id: 'g1' }, { id: 'g2' }]);
      expect(await Effect.runPromise(runtime.run(read, undefined))).toEqual(expected);
      expect(await Effect.runPromise(runtime.run(read.limit(1), undefined))).toEqual(
        await Effect.runPromise(memory.run(read.limit(1), undefined)),
      );
      expect(await Effect.runPromise(runtime.count(read, undefined))).toBe(expected.length);
      expect(prepare).toHaveBeenCalledTimes(3);
      for (const [sql] of prepare.mock.calls) {
        expect(sql).toMatch(/EXISTS\s*\(SELECT\b/i);
        expect(sql).toContain('"gratitude_tags"');
        expect(sql).toContain('?');
        expect(sql).not.toContain(category);
      }
      const [readSql] = prepare.mock.calls[0]!;
      prepare.mockRestore();
      const plan = database.prepare(`EXPLAIN QUERY PLAN ${readSql}`).all(category) as {
        detail: string;
      }[];
      const details = plan.map(step => step.detail).join('\n');
      expect(details).toMatch(/SEARCH .*INDEX tags_by_category \(category=\?\)/);
      expect(details).toMatch(
        /SEARCH .*INDEX (?:sqlite_autoindex_gratitude_tags_1|gratitude_tags_by_gratitude) \((?:tag_id=\? AND gratitude_id=\?|gratitude_id=\? AND tag_id=\?)\)/,
      );
      expect(storage.graphReadCapabilities?.relationSelections).toBe(true);
    } finally {
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
