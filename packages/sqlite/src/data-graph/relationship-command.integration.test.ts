import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createEntityRef,
  entity as defineEntity,
  field,
  query,
  relationConstraint,
  relationship,
} from '@ontahi/core';
import { entity, relation } from '@ontahi/core/entity';
import { ontahi } from '@ontahi/core/runtime/server';
import { Effect } from 'effect';
import { describe, expect, it } from 'vitest';

import {
  createSqliteDataGraphRuntime,
  createSqliteDataGraphStorage,
  sqliteMapping,
  type SqliteDataGraphDatabase,
} from './index.js';

const sqlite = process.getBuiltinModule('node:sqlite') as
  | { DatabaseSync: new (filename: string) => SqliteDataGraphDatabase & { close(): void } }
  | undefined;

const courseFields = { id: field.id(), capacity: field.number() };
const Course = entity.ref('Course', { fields: courseFields });
const Student = entity({
  name: 'Student',
  fields: {
    id: field.id(),
    active: field.boolean(),
    course: field.nullable(field.ref(Course)),
    home: field.ref(Course),
  },
});
const Courses = entity({
  name: 'Course',
  fields: courseFields,
  relations: {
    students: relation.hasMany(Student, {
      via: 'course',
      constraints: [
        relationConstraint.target(Student, row => row.active.eq(true), {
          code: 'inactive',
          message: 'Student inactive.',
        }),
        relationConstraint.countAtMost('capacity', { code: 'full', message: 'Course full.' }),
      ],
    }),
  },
});

const withDatabase = async (
  test: (
    database: SqliteDataGraphDatabase,
    storage: ReturnType<typeof createSqliteDataGraphStorage>,
  ) => Promise<void>,
) => {
  const dir = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-relations-'));
  const database = new sqlite!.DatabaseSync(join(dir, 'graph.sqlite'));
  try {
    database.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE courses (id TEXT PRIMARY KEY, capacity INTEGER NOT NULL);
      CREATE TABLE students (
        id TEXT PRIMARY KEY, active INTEGER NOT NULL, course_id TEXT REFERENCES courses(id), home_id TEXT NOT NULL REFERENCES courses(id)
      );
      INSERT INTO courses VALUES ('a', 1), ('b', 2);
      INSERT INTO students VALUES ('s1', 1, NULL, 'a'), ('s2', 1, NULL, 'a'), ('s3', 0, NULL, 'a');
    `);
    const storage = createSqliteDataGraphStorage({ database });
    ontahi({ storage, entities: [Courses, Student] });
    await test(database, storage);
  } finally {
    database.close();
    await rm(dir, { recursive: true, force: true });
  }
};

const a = createEntityRef(Courses, { id: 'a' });
const b = createEntityRef(Courses, { id: 'b' });
const student = createEntityRef(Student, { id: 's1' });
const course = relationship(Student, 'course', student);
const link = course.assign(a);
const fact = (target: typeof a) => ({ relation: link.relation, source: student, target });
const membership = (database: SqliteDataGraphDatabase) =>
  database.prepare('SELECT course_id AS course FROM students WHERE id = ?').all('s1');

describe.skipIf(!sqlite)('SQLite direct Relationship Commands', () => {
  it('returns exact link, replacement, inverse unlink and no-op deltas', () =>
    withDatabase(async (database, storage) => {
      const runtime = storage.createRuntime();
      const run = (command: typeof link) =>
        Effect.runPromise(runtime.runRelationshipCommand(command));
      const emptyDelta = { status: 'applied', delta: { added: [], removed: [] } };
      await expect(run(link)).resolves.toEqual({
        status: 'applied',
        delta: { added: [fact(a)], removed: [] },
      });
      await expect(run(link)).resolves.toEqual(emptyDelta);
      await expect(run(course.assign(b, { ifCurrent: a }))).resolves.toEqual({
        status: 'applied',
        delta: { added: [fact(b)], removed: [fact(a)] },
      });
      await expect(
        run(Courses.refById('a').students.remove(Student.refById('s1'))),
      ).resolves.toEqual(emptyDelta);
      expect(membership(database)).toEqual([{ course: 'b' }]);
      await expect(
        run(Courses.refById('b').students.remove(Student.refById('s1'))),
      ).resolves.toEqual({
        status: 'applied',
        delta: { added: [], removed: [fact(b)] },
      });
      await expect(run(course.clear())).resolves.toEqual(emptyDelta);
      await run(link);
      await expect(run(course.clear())).resolves.toEqual({
        status: 'applied',
        delta: { added: [], removed: [fact(a)] },
      });
      expect(membership(database)).toEqual([{ course: null }]);
    }));

  it('preserves both boolean identity values in comparisons and returned facts', () =>
    withDatabase(async database => {
      const Flag = defineEntity('Flag', { enabled: field.boolean() })
        .locators({ byEnabled: 'enabled' })
        .identity('byEnabled');
      const Entry = defineEntity('Entry', {
        id: field.id(),
        flag: field.nullable(field.ref(Flag)),
      });
      database.exec(`
        CREATE TABLE flags (enabled INTEGER PRIMARY KEY);
        CREATE TABLE entries (id TEXT PRIMARY KEY, flag_enabled INTEGER REFERENCES flags(enabled));
        INSERT INTO flags VALUES (0), (1);
        INSERT INTO entries VALUES ('entry', 1);
      `);
      const runtime = createSqliteDataGraphRuntime({
        database,
        mappings: [
          sqliteMapping({ entity: Flag, table: 'flags', columns: { enabled: 'enabled' } }),
          sqliteMapping({
            entity: Entry,
            table: 'entries',
            columns: { id: 'id', flag: 'flag_enabled' },
          }),
        ],
      });
      const entry = createEntityRef(Entry, { id: 'entry' });
      const enabled = createEntityRef(Flag, { enabled: true });
      const disabled = createEntityRef(Flag, { enabled: false });
      const flag = relationship(Entry, 'flag', entry);
      const sameTarget = flag.assign(enabled);
      const run = (command: typeof sameTarget) =>
        Effect.runPromise(runtime.runRelationshipCommand(command));
      const fact = (target: typeof enabled | typeof disabled) => ({
        relation: sameTarget.relation,
        source: entry,
        target,
      });

      await expect(run(sameTarget)).resolves.toEqual({
        status: 'applied',
        delta: { added: [], removed: [] },
      });
      await expect(run(flag.assign(disabled, { ifCurrent: enabled }))).resolves.toEqual({
        status: 'applied',
        delta: { added: [fact(disabled)], removed: [fact(enabled)] },
      });
      await expect(Effect.runPromise(runtime.get(query(Entry), undefined))).resolves.toEqual({
        id: 'entry',
        flag: disabled,
      });
      await expect(run({ ...flag.clear(), target: disabled })).resolves.toEqual({
        status: 'applied',
        delta: { added: [], removed: [fact(disabled)] },
      });
      expect(database.prepare('SELECT flag_enabled FROM entries').all()).toEqual([
        { flag_enabled: null },
      ]);
    }));

  it('rejects or skips stale links and preserves the stored target', () =>
    withDatabase(async (database, storage) => {
      const runtime = storage.createRuntime();
      const run = (command: typeof link) => runtime.runRelationshipCommand(command);
      await Effect.runPromise(run(link));
      const stale = course.assign(b, { ifCurrent: b });
      await expect(Effect.runPromise(Effect.either(run(stale)))).resolves.toMatchObject({
        _tag: 'Left',
        left: { reason: 'relationship_precondition_failed' },
      });
      await expect(
        Effect.runPromise(run(course.assign(b, { ifCurrent: b, onMismatch: 'skip' }))),
      ).resolves.toMatchObject({ status: 'not-applied' });
      expect(membership(database)).toEqual([{ course: 'a' }]);
    }));

  it('checks endpoints, required fields and participant constraints', () =>
    withDatabase(async (database, storage) => {
      const runtime = storage.createRuntime();
      const run = (command: typeof link) =>
        Effect.runPromise(Effect.either(runtime.runRelationshipCommand(command)));
      const ref = (id: string) => createEntityRef(Courses, { id });
      await expect(run(course.assign(ref('missing')))).resolves.toMatchObject({
        _tag: 'Left',
        left: { reason: 'cardinality_mismatch' },
      });
      await expect(
        run(relationship(Student, 'course', Student.refById('s3')).assign(b)),
      ).resolves.toMatchObject({
        _tag: 'Left',
        left: { reason: 'relation_constraint_rejected', rejection: { code: 'inactive' } },
      });
      await expect(run(relationship(Student, 'home', student).clear())).resolves.toMatchObject({
        _tag: 'Left',
        left: { reason: 'invalid_command' },
      });
      await expect(run(link)).resolves.toMatchObject({ _tag: 'Right' });
      const other = relationship(Student, 'course', createEntityRef(Student, { id: 's2' }));
      await expect(run(other.assign(a))).resolves.toMatchObject({
        _tag: 'Left',
        left: { reason: 'relation_constraint_rejected', rejection: { code: 'full' } },
      });
      expect(database.prepare('SELECT id FROM students WHERE course_id = ?').all('a')).toEqual([
        { id: 's1' },
      ]);
    }));

  it('rolls back a link when a later command in the same transaction fails', () =>
    withDatabase(async (database, storage) => {
      const runtime = storage.createRuntime();
      const stale = course.assign(b, { ifCurrent: b });
      const result = await Effect.runPromise(
        Effect.either(
          runtime.transaction(tx =>
            tx.runRelationshipCommand(link).pipe(Effect.zipRight(tx.runRelationshipCommand(stale))),
          ),
        ),
      );
      expect(result).toMatchObject({
        _tag: 'Left',
        left: { reason: 'relationship_precondition_failed' },
      });
      expect(membership(database)).toEqual([{ course: null }]);
    }));
});
