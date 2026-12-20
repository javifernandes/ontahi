import {
  createSqliteDataGraphRuntime,
  sqliteDatabaseFromWasm,
  sqliteMapping,
  type SqliteDataGraphDatabase,
} from '@ontahi/sqlite/data-graph';
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

import { Gratitude } from '../entities/gratitude.js';
import { JournalSummary } from '../entities/summary.js';
import { Tag } from '../entities/tag.js';

import './journal-model.js';

export const openSqliteJournalGraph = async () => {
  const sqlite = await sqlite3InitModule();
  return {
    graphRuntime: createSqliteJournalGraph(sqliteDatabaseFromWasm(new sqlite.oo1.DB(':memory:'))),
    kind: 'sqlite' as const,
  };
};

export const openOpfsJournalDatabase = async (directory = '.ontahi-gratitude-journal') => {
  const sqlite = await sqlite3InitModule();
  const pool = await sqlite.installOpfsSAHPoolVfs({
    directory,
    preserveOnInitFailure: true,
  });
  return sqliteDatabaseFromWasm(new pool.OpfsSAHPoolDb('/journal.sqlite3'));
};

export const openOpfsJournalGraph = async () => ({
  graphRuntime: createSqliteJournalGraph(await openOpfsJournalDatabase()),
  kind: 'sqlite' as const,
});

export const createSqliteJournalGraph = (
  database: SqliteDataGraphDatabase,
  { summaries = false } = {},
) => {
  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS journal_entries (
      id TEXT PRIMARY KEY, date TEXT NOT NULL,
      gratitudes TEXT NOT NULL CHECK (json_valid(gratitudes))
    );
    CREATE TABLE IF NOT EXISTS gratitudes (
      id TEXT PRIMARY KEY, date TEXT NOT NULL, position INTEGER NOT NULL, text TEXT NOT NULL,
      UNIQUE (date, position)
    );
    CREATE TABLE IF NOT EXISTS tags (id TEXT PRIMARY KEY, label TEXT NOT NULL, normalized_label TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS gratitude_tags (
      tag_id TEXT NOT NULL REFERENCES tags(id),
      gratitude_id TEXT NOT NULL REFERENCES gratitudes(id),
      PRIMARY KEY (tag_id, gratitude_id)
    );
    INSERT INTO gratitudes (id, date, position, text)
      SELECT 'legacy:' || entry.id || ':' || item.key, entry.date, item.key + 1, item.value
      FROM journal_entries AS entry JOIN json_each(entry.gratitudes) AS item
      WHERE item.type = 'text'
      ON CONFLICT (id) DO NOTHING;
  `);
  if (summaries)
    database.exec(`CREATE TABLE IF NOT EXISTS journal_summaries (
      id TEXT PRIMARY KEY, date TEXT NOT NULL, entry_count INTEGER NOT NULL
    )`);
  return createSqliteDataGraphRuntime({
    database,
    mappings: [
      ...(summaries
        ? [
            sqliteMapping({
              entity: JournalSummary,
              table: 'journal_summaries',
              columns: { id: 'id', date: 'date', entryCount: 'entry_count' },
            }),
          ]
        : []),
      sqliteMapping({
        entity: Gratitude,
        table: 'gratitudes',
        columns: { id: 'id', date: 'date', position: 'position', text: 'text' },
      }),
      sqliteMapping({
        entity: Tag,
        table: 'tags',
        columns: { id: 'id', label: 'label', normalizedLabel: 'normalized_label' },
      }),
    ],
  });
};
