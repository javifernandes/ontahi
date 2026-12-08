import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createEntityRef, field, mutateEntity, query, type GraphCommandSpec } from '@ontahi/core';
import { entity } from '@ontahi/core/entity';
import { ontahi } from '@ontahi/core/runtime/server';
import { Deferred, Effect, Fiber } from 'effect';
import { describe, expect, it } from 'vitest';

import { conformanceGraph } from '../../../sql/src/data-graph/fixtures.test-support.js';
import { dataGraphRuntimeConformance } from '../../../sql/src/data-graph/runtime-conformance.test-support.js';

import {
  createSqliteDataGraphRuntime,
  createSqliteDataGraphStorage,
  type SqliteDataGraphDatabase,
} from './index.js';

type Database = SqliteDataGraphDatabase & { close(): void };
const sqlite = process.getBuiltinModule('node:sqlite') as
  | { DatabaseSync: new (filename: string) => Database }
  | undefined;
const { BookWithChapters: Book, mappings } = conformanceGraph;

const databaseFixture = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-graph-'));
  const filename = join(dir, 'exercise.sqlite');
  const database = new sqlite!.DatabaseSync(filename);
  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE books (id TEXT PRIMARY KEY, slug TEXT UNIQUE, title TEXT NOT NULL, published INTEGER NOT NULL, note TEXT);
    CREATE TABLE chapters (id TEXT PRIMARY KEY, book_id TEXT REFERENCES books(id), title TEXT, position INTEGER);
    CREATE TABLE blocks (id TEXT PRIMARY KEY, chapter_id TEXT REFERENCES chapters(id), content TEXT, position INTEGER);
    INSERT INTO books VALUES ('book-1', 'alpha', 'Alpha', 0, NULL), ('book-2', 'beta', 'Beta', 1, 'featured');
    INSERT INTO chapters VALUES ('chapter-2', 'book-1', 'Second', 2), ('chapter-1', 'book-1', 'First', 1);
    INSERT INTO blocks VALUES ('block-2', 'chapter-1', 'world', 2), ('block-1', 'chapter-1', 'hello', 1);
  `);
  return {
    database,
    filename,
    runtime: createSqliteDataGraphRuntime({ database, mappings }),
    async close() {
      database.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
};

if (sqlite) dataGraphRuntimeConformance('SQLite', databaseFixture);
else it.skip('requires a Node host with node:sqlite for file-backed conformance', () => {});

const insert = (id: string, slug = id): GraphCommandSpec => ({
  kind: 'command',
  operation: 'insert',
  root: Book,
  selection: { kind: 'none' },
  payload: { id, slug, title: id, published: false, note: null },
});
const byId = (id: string) => query(Book).where(row => row.id.eq(id));

describe.skipIf(!sqlite)('SQLite Data Graph storage', () => {
  it('distinguishes JSON strings and numbers in reads, reflection and mutation guards', async () => {
    const fixture = await databaseFixture();
    const Item = entity({
      name: 'Item',
      fields: { id: field.id(), label: field.string(), metadata: field.json<string | number>() },
    });
    try {
      fixture.database.exec('CREATE TABLE items (id TEXT PRIMARY KEY, label TEXT, metadata TEXT)');
      const storage = createSqliteDataGraphStorage({ database: fixture.database });
      const app = ontahi({ storage, entities: [Item] });
      const runtime = storage.createRuntime();
      const records = [
        { id: 'number', label: '1', metadata: 1 },
        { id: 'string', label: '1', metadata: '1' },
      ];
      for (const record of records) {
        await Effect.runPromise(
          runtime.runEntityMutationCommand(mutateEntity(Item).create(record)),
        );
      }

      for (const record of records) {
        await expect(
          app.graph.read(query(Item).where(row => row.metadata.eq(record.metadata))),
        ).resolves.toEqual([record]);
        await expect(
          app.graph.read(query(Item).where(row => row.metadata.in([record.metadata]))),
        ).resolves.toEqual([record]);
        await expect(
          storage.readEntityData({
            entityName: 'Item',
            filters: [{ field: 'metadata', operator: 'in', values: [record.metadata] }],
          }),
        ).resolves.toMatchObject({ rows: [record], totalCount: 1 });
      }
      await expect(
        storage.readEntityData({
          entityName: 'Item',
          filters: [{ field: 'metadata', operator: 'equals', value: '1' }],
        }),
      ).resolves.toMatchObject({ rows: [records[1]], totalCount: 1 });
      await expect(
        app.graph.read(query(Item).where(row => row.label.eq('1'))),
      ).resolves.toHaveLength(2);

      const update = (id: string, metadata: string | number) =>
        runtime.runEntityMutationCommand(
          mutateEntity(Item).update(
            createEntityRef(Item, { id }),
            { label: 'updated' },
            { if: { metadata } },
          ),
        );
      for (const record of records) {
        const mismatch = typeof record.metadata === 'string' ? 1 : '1';
        await expect(
          Effect.runPromise(Effect.either(update(record.id, mismatch))),
        ).resolves.toMatchObject({
          _tag: 'Left',
          left: { reason: 'entity_mutation_condition_not_met' },
        });
        await expect(
          app.graph.read(query(Item).where(row => row.id.eq(record.id))),
        ).resolves.toEqual([record]);
        await expect(Effect.runPromise(update(record.id, record.metadata))).resolves.toMatchObject({
          updated: [{ values: { label: 'updated' } }],
        });
      }
    } finally {
      await fixture.close();
    }
  });

  it('rolls back a failed upsert batch even when the outer transaction catches it', async () => {
    const fixture = await databaseFixture();
    try {
      const upsert: GraphCommandSpec = {
        ...insert('new-book', 'new-slug'),
        operation: 'upsert',
        payload: [insert('new-book', 'new-slug').payload, insert('book-1', 'other-slug').payload],
        upsert: { conflictOn: ['slug'], strategy: 'ignore' },
      };
      await Effect.runPromise(
        fixture.runtime.transaction(tx =>
          Effect.gen(function* () {
            const result = yield* Effect.either(tx.runCommand(upsert));
            expect(result).toMatchObject({ _tag: 'Left', left: { reason: 'execution_failed' } });
            expect(yield* tx.get(byId('new-book'), undefined)).toBeNull();
            yield* tx.runCommand(insert('outer-commit'));
          }),
        ),
      );
      await expect(
        Effect.runPromise(fixture.runtime.get(byId('new-book'), undefined)),
      ).resolves.toBeNull();
      await expect(
        Effect.runPromise(fixture.runtime.get(byId('outer-commit'), undefined)),
      ).resolves.toMatchObject({ id: 'outer-commit' });
    } finally {
      await fixture.close();
    }
  });

  it('rolls back the first command when the second command fails', async () => {
    const fixture = await databaseFixture();
    try {
      const { runtime } = fixture;
      const result = await Effect.runPromise(
        Effect.either(
          runtime.transaction(tx =>
            tx
              .runCommand(insert('uncommitted'))
              .pipe(Effect.zipRight(tx.runCommand(insert('conflict', 'alpha')))),
          ),
        ),
      );
      expect(result).toMatchObject({ _tag: 'Left', left: { reason: 'execution_failed' } });
      expect(await Effect.runPromise(runtime.get(byId('uncommitted'), undefined))).toBeNull();
      expect(await Effect.runPromise(runtime.count(query(Book), undefined))).toBe(2);
    } finally {
      await fixture.close();
    }
  });

  it('isolates root reads while an interruptible transaction holds the connection', async () => {
    const fixture = await databaseFixture();
    try {
      const started = await Effect.runPromise(Deferred.make<void>());
      const tx = Effect.runFork(
        fixture.runtime.transaction(runtime =>
          runtime
            .runCommand(insert('interrupted'))
            .pipe(
              Effect.zipRight(Deferred.succeed(started, undefined)),
              Effect.zipRight(Effect.never),
            ),
        ),
      );
      await Effect.runPromise(Deferred.await(started));
      const secondRuntime = createSqliteDataGraphRuntime({ database: fixture.database, mappings });
      const observer = Effect.runFork(secondRuntime.get(byId('interrupted'), undefined));
      expect(observer.unsafePoll()).toBeNull();
      await Effect.runPromise(Fiber.interrupt(tx));
      await expect(Effect.runPromise(Fiber.join(observer))).resolves.toBeNull();
    } finally {
      await fixture.close();
    }
  });

  it('binds application entities and reads committed records after reopening the file', async () => {
    const fixture = await databaseFixture();
    const Item = entity({
      name: 'Item',
      fields: { id: field.id(), label: field.string(), done: field.boolean() },
    });
    try {
      fixture.database.exec(
        'CREATE TABLE items (id TEXT PRIMARY KEY, label TEXT NOT NULL, done INTEGER NOT NULL)',
      );
      const storage = createSqliteDataGraphStorage({ database: fixture.database });
      ontahi({ storage, entities: [Item] });
      const runtime = storage.createRuntime();
      const delta = await Effect.runPromise(
        runtime.runEntityMutationCommand(
          mutateEntity(Item).create({ id: 'persisted', label: 'A 100% literal', done: true }),
        ),
      );
      expect(delta).toMatchObject({
        created: [
          { entityName: 'Item', values: { id: 'persisted', label: 'A 100% literal', done: true } },
        ],
        deleted: [],
        updated: [],
      });
      const readBack = new sqlite!.DatabaseSync(fixture.filename);
      try {
        const restored = createSqliteDataGraphStorage({ database: readBack });
        const app = ontahi({ storage: restored, entities: [Item] });
        await expect(app.graph.read(query(Item))).resolves.toEqual([
          { id: 'persisted', label: 'A 100% literal', done: true },
        ]);
        const result = await restored.readEntityData({ entityName: 'Item', search: '100%' });
        expect(result.rows).toEqual([{ id: 'persisted', label: 'A 100% literal', done: true }]);
        expect(result.totalCount).toBe(1);
      } finally {
        readBack.close();
      }
    } finally {
      await fixture.close();
    }
  });
});
