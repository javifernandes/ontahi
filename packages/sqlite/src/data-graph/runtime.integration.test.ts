import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { field, mutateEntity, query, type GraphCommandSpec } from '@ontahi/core';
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

if (sqlite) dataGraphRuntimeConformance('SQLite', databaseFixture, { upsert: false });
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
