import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createEntityRef,
  entity as defineEntity,
  field,
  mutateEntity,
  query,
  toGraphReadRequest,
  type GraphCommandSpec,
} from '@ontahi/core';
import { entity } from '@ontahi/core/entity';
import { ontahi } from '@ontahi/core/runtime/server';
import { Deferred, Effect, Fiber, Stream, TestClock, TestContext } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { conformanceGraph } from '../../../sql/src/data-graph/fixtures.test-support.js';
import { dataGraphRuntimeConformance } from '../../../sql/src/data-graph/runtime-conformance.test-support.js';

import {
  createSqliteDataGraphRuntime,
  createSqliteDataGraphStorage,
  sqliteMapping,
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
const busyFailure = {
  _tag: 'Left',
  left: { reason: 'execution_failed', cause: { errcode: 5 } },
};

describe.skipIf(!sqlite)('SQLite Data Graph storage', () => {
  it('exposes authorized observation through the application Graph Read observer', async () => {
    const fixture = await databaseFixture();
    const controller = new AbortController();
    try {
      const ObservedNote = entity({ name: 'ObservedNote', fields: { id: field.id() } });
      fixture.database.exec('CREATE TABLE observed_notes (id TEXT PRIMARY KEY)');
      const storage = createSqliteDataGraphStorage({
        database: fixture.database,
        observationIntervalMs: 10,
      });
      const application = ontahi({
        storage,
        entities: [ObservedNote],
      });
      const observe = application.createGraphReadObserver([
        {
          entity: ObservedNote,
          scope: 'all',
          fields: { id: { select: true, filter: ['eq'] } },
          modes: ['run'],
          cardinalities: ['many'],
          maxLimit: 10,
        },
      ]);
      const request = toGraphReadRequest(
        query(ObservedNote).where(row => row.id.eq('new-note')),
        'run',
      );
      const subscription = observe(request, {
        authority: undefined,
        signal: controller.signal,
      })[Symbol.asyncIterator]();
      await expect(subscription.next()).resolves.toMatchObject({
        done: false,
        value: { kind: 'graph-read-result', value: [] },
      });
      await Effect.runPromise(
        storage
          .createRuntime()
          .runEntityMutationCommand(mutateEntity(ObservedNote).create({ id: 'new-note' })),
      );
      await expect(subscription.next()).resolves.toMatchObject({
        done: false,
        value: { kind: 'graph-read-result', value: [{ id: 'new-note' }] },
      });
      controller.abort();
      await expect(subscription.next()).resolves.toMatchObject({ done: true });
    } finally {
      controller.abort();
      await fixture.close();
    }
  });

  it('observes committed result changes across connections and stops reading when interrupted', async () => {
    const fixture = await databaseFixture();
    const second = new sqlite!.DatabaseSync(fixture.filename);
    const observationIntervalMs = 20;
    try {
      const observer = createSqliteDataGraphStorage({
        database: fixture.database,
        mappings,
        observationIntervalMs,
      }).createRuntime();
      const read = query(Book)
        .where(row => row.id.in(['local', 'external']))
        .orderBy(row => row.id.asc());
      const prepare = vi.spyOn(fixture.database, 'prepare');
      const snapshots: string[][] = [];
      await Effect.runPromise(
        Effect.gen(function* () {
          const initial = yield* Deferred.make<void>();
          const subscription = yield* Effect.forkScoped(
            observer
              .observe(read, undefined)
              .pipe(
                Stream.runForEach(rows =>
                  Effect.sync(() => snapshots.push(rows.map(row => row.id))).pipe(
                    Effect.zipRight(Deferred.succeed(initial, undefined)),
                  ),
                ),
              ),
          );
          yield* Deferred.await(initial);
          expect(snapshots).toEqual([[]]);

          const localTransaction = fixture.runtime.transaction(tx =>
            Effect.gen(function* () {
              yield* tx.runCommand(insert('local'));
              yield* TestClock.adjust(observationIntervalMs);
              expect(snapshots).toEqual([[]]);
            }),
          );
          yield* localTransaction;
          yield* TestClock.adjust(observationIntervalMs);
          expect(snapshots).toEqual([[], ['local']]);

          second.exec(
            "BEGIN IMMEDIATE; INSERT INTO books VALUES ('external', 'external', 'External', 0, NULL)",
          );
          yield* TestClock.adjust(observationIntervalMs);
          second.exec('ROLLBACK');
          yield* TestClock.adjust(observationIntervalMs);
          expect(snapshots).toEqual([[], ['local']]);

          second.exec("INSERT INTO books VALUES ('external', 'external', 'External', 0, NULL)");
          yield* TestClock.adjust(observationIntervalMs);
          expect(snapshots).toEqual([[], ['local'], ['external', 'local']]);
          yield* TestClock.adjust(observationIntervalMs);
          expect(snapshots).toHaveLength(3);

          yield* Fiber.interrupt(subscription);
          prepare.mockClear();
          yield* TestClock.adjust(observationIntervalMs * 2);
          expect(prepare).not.toHaveBeenCalled();
        }).pipe(Effect.scoped, Effect.provide(TestContext.TestContext)),
      );
    } finally {
      second.close();
      await fixture.close();
    }
  });

  it('round-trips supported field values through RETURNING and a fresh connection', async () => {
    const fixture = await databaseFixture();
    const Kind = defineEntity('StoredKind', { id: field.number() })
      .locators({ byId: 'id' })
      .identity('byId');
    const StoredRecord = defineEntity('StoredRecord', {
      id: field.id(),
      title: field.string(),
      whole: field.number(),
      fraction: field.number(),
      enabled: field.boolean(),
      state: field.enum(['ready', 'done']),
      metadata: field.nullable(field.json()),
      kind: field.nullable(field.ref(Kind)),
    });
    const recordMappings = [
      sqliteMapping({ entity: Kind, table: 'stored_kinds', columns: { id: 'id' } }),
      sqliteMapping({
        entity: StoredRecord,
        table: 'stored_records',
        columns: {
          id: 'id',
          title: 'title',
          whole: 'whole',
          fraction: 'fraction',
          enabled: 'enabled',
          state: 'state',
          metadata: 'metadata',
          kind: 'kind_id',
        },
      }),
    ];
    try {
      fixture.database.exec(`
        CREATE TABLE stored_kinds (id INTEGER PRIMARY KEY);
        CREATE TABLE stored_records (
          id TEXT PRIMARY KEY, title TEXT, whole INTEGER, fraction REAL, enabled INTEGER,
          state TEXT, metadata TEXT, kind_id INTEGER REFERENCES stored_kinds(id)
        );
        INSERT INTO stored_kinds VALUES (42);
      `);
      const records = [
        {
          id: 'populated',
          title: 'Gratitud por un café ☕',
          whole: Number.MAX_SAFE_INTEGER,
          fraction: -12.25,
          enabled: true,
          state: 'ready',
          metadata: { notes: ['café', 0, false, null], empty: {} },
          kind: createEntityRef(Kind, { id: 42 }),
        },
        {
          id: 'nullable',
          title: '',
          whole: 0,
          fraction: 0.5,
          enabled: false,
          state: 'done',
          metadata: null,
          kind: null,
        },
        {
          id: 'array',
          title: 'JSON array',
          whole: -1,
          fraction: 1.5,
          enabled: false,
          state: 'done',
          metadata: ['first', { nested: true }],
          kind: null,
        },
      ];
      const runtime = createSqliteDataGraphRuntime({
        database: fixture.database,
        mappings: recordMappings,
      });
      const returning = [
        'id',
        'title',
        'whole',
        'fraction',
        'enabled',
        'state',
        'metadata',
        'kind',
      ];
      for (const record of records) {
        const command: GraphCommandSpec = {
          kind: 'command',
          operation: 'insert',
          root: StoredRecord,
          selection: { kind: 'none' },
          payload: record,
          returning,
          cardinality: 'one',
        };
        expect(await Effect.runPromise(runtime.runCommand(command))).toEqual(record);
      }
      expect(
        fixture.database
          .prepare(
            'SELECT enabled, typeof(metadata) AS metadataType, kind_id FROM stored_records WHERE id = ?',
          )
          .all('populated'),
      ).toEqual([{ enabled: 1, metadataType: 'text', kind_id: 42 }]);
      const reopened = new sqlite!.DatabaseSync(fixture.filename);
      try {
        const restored = createSqliteDataGraphRuntime({
          database: reopened,
          mappings: recordMappings,
        });
        for (const record of records) {
          expect(
            await Effect.runPromise(
              restored.get(
                query(StoredRecord).where(row => row.id.eq(record.id)),
                undefined,
              ),
            ),
          ).toEqual(record);
        }
      } finally {
        reopened.close();
      }
    } finally {
      await fixture.close();
    }
  });

  it('reports unsupported parameters and stored representations without committing rejected writes', async () => {
    const fixture = await databaseFixture();
    const Value = defineEntity('StoredValue', {
      id: field.id(),
      scalar: field.string(),
      enabled: field.boolean(),
      metadata: field.json(),
    });
    try {
      fixture.database.exec(`
        CREATE TABLE stored_values (id TEXT PRIMARY KEY, scalar TEXT, enabled INTEGER, metadata TEXT);
        INSERT INTO stored_values VALUES
          ('blob', x'00ff', 1, '{}'),
          ('boolean', 'ok', 2, '{}'),
          ('json-blob', 'ok', 0, x'7b7d'),
          ('json-syntax', 'ok', 0, '{');
      `);
      const runtime = createSqliteDataGraphRuntime({
        database: fixture.database,
        mappings: [
          sqliteMapping({
            entity: Value,
            table: 'stored_values',
            columns: { id: 'id', scalar: 'scalar', enabled: 'enabled', metadata: 'metadata' },
          }),
        ],
      });
      const rejectedParameters = [
        NaN,
        Infinity,
        -Infinity,
        1n,
        undefined,
        new Date('2026-12-11T00:00:00Z'),
        new Uint8Array([1]),
        { arbitrary: true },
        [1],
      ];
      const write = (payload: Record<string, unknown>) =>
        runtime.runCommand({
          kind: 'command',
          operation: 'insert',
          root: Value,
          selection: { kind: 'none' },
          payload: { id: 'rejected', enabled: true, metadata: {}, ...payload },
        });
      const failure = (cause: Error) => ({
        _tag: 'Left',
        left: { reason: 'execution_failed', cause },
      });
      for (const scalar of rejectedParameters) {
        expect(await Effect.runPromise(Effect.either(write({ scalar })))).toMatchObject(
          failure(
            new TypeError(
              'SQLite Data Graph expects a finite number, string, boolean, or null parameter.',
            ),
          ),
        );
      }
      expect(
        await Effect.runPromise(Effect.either(write({ scalar: 'ok', metadata: { value: 1n } }))),
      ).toMatchObject(failure(expect.any(TypeError)));
      expect(await Effect.runPromise(runtime.count(query(Value), undefined))).toBe(4);
      const badRows = [
        ['blob', new TypeError('Unsupported SQLite value for StoredValue.scalar.')],
        ['boolean', new TypeError('Invalid SQLite boolean for StoredValue.enabled.')],
        ['json-blob', new TypeError('Expected SQLite JSON text for StoredValue.metadata.')],
        ['json-syntax', expect.any(SyntaxError)],
      ] as const;
      for (const [id, cause] of badRows) {
        const read = query(Value).where(row => row.id.eq(id));
        expect(await Effect.runPromise(Effect.either(runtime.get(read, undefined)))).toMatchObject(
          failure(cause),
        );
      }
      await Effect.runPromise(write({ id: 'valid', scalar: 'ok' }));
      expect(await Effect.runPromise(runtime.count(query(Value), undefined))).toBe(5);
    } finally {
      await fixture.close();
    }
  });

  it.each(['DELETE', 'WAL'])(
    'rejects a competing writer before running its transaction and allows retry after commit (%s)',
    async journalMode => {
      const fixture = await databaseFixture();
      const second = new sqlite!.DatabaseSync(fixture.filename);
      try {
        expect(fixture.database.prepare(`PRAGMA journal_mode = ${journalMode}`).all()).toEqual([
          { journal_mode: journalMode.toLowerCase() },
        ]);
        second.exec('PRAGMA busy_timeout = 0');
        const contender = createSqliteDataGraphRuntime({ database: second, mappings });
        let attempts = 0;
        const write = contender.transaction(tx =>
          Effect.sync(() => {
            attempts += 1;
          }).pipe(Effect.zipRight(tx.runCommand(insert('contender')))),
        );

        await Effect.runPromise(
          fixture.runtime.transaction(tx =>
            Effect.gen(function* () {
              yield* tx.runCommand(insert('first-writer'));
              expect(yield* contender.get(byId('first-writer'), undefined)).toBeNull();
              expect(yield* Effect.either(write)).toMatchObject(busyFailure);
              expect(attempts).toBe(0);
            }),
          ),
        );
        expect(
          await Effect.runPromise(contender.get(byId('first-writer'), undefined)),
        ).toMatchObject({ id: 'first-writer' });
        expect(await Effect.runPromise(contender.get(byId('contender'), undefined))).toBeNull();
        await Effect.runPromise(write);
        expect(attempts).toBe(1);
        expect(
          await Effect.runPromise(fixture.runtime.get(byId('contender'), undefined)),
        ).toMatchObject({ id: 'contender' });
      } finally {
        second.close();
        await fixture.close();
      }
    },
  );

  it('rolls back the whole write transaction when a reader blocks commit in rollback-journal mode', async () => {
    const fixture = await databaseFixture();
    const reader = new sqlite!.DatabaseSync(fixture.filename);
    try {
      fixture.database.exec('PRAGMA journal_mode = DELETE; PRAGMA busy_timeout = 0');
      reader.exec('BEGIN');
      reader.prepare('SELECT id FROM books').all();

      const write = fixture.runtime.transaction(tx =>
        Effect.gen(function* () {
          yield* tx.runCommand(insert('pending-one'));
          yield* tx.runCommand(insert('pending-two'));
          expect(yield* tx.get(byId('pending-two'), undefined)).toMatchObject({
            id: 'pending-two',
          });
        }),
      );
      expect(await Effect.runPromise(Effect.either(write))).toMatchObject(busyFailure);
      reader.exec('ROLLBACK');
      expect(await Effect.runPromise(fixture.runtime.count(query(Book), undefined))).toBe(2);

      await Effect.runPromise(write);
      expect(reader.prepare('SELECT id FROM books ORDER BY id').all()).toEqual([
        { id: 'book-1' },
        { id: 'book-2' },
        { id: 'pending-one' },
        { id: 'pending-two' },
      ]);
    } finally {
      reader.close();
      await fixture.close();
    }
  });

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
