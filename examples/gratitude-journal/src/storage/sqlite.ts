import {
  createSqliteDataGraphRuntime,
  sqliteDatabaseFromWasm,
  sqliteMapping,
  type SqliteDataGraphDatabase,
} from '@ontahi/sqlite/data-graph';
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

import { JournalEntry } from '../entities/journal-entry.js';

export const openSqliteJournalGraph = async () => {
  const sqlite = await sqlite3InitModule();
  return createSqliteJournalGraph(sqliteDatabaseFromWasm(new sqlite.oo1.DB(':memory:')));
};

export const openOpfsJournalGraph = async () => {
  const sqlite = await sqlite3InitModule();
  const pool = await sqlite.installOpfsSAHPoolVfs({
    directory: '.ontahi-gratitude-journal',
    preserveOnInitFailure: true,
  });
  return createSqliteJournalGraph(
    sqliteDatabaseFromWasm(new pool.OpfsSAHPoolDb('/journal.sqlite3')),
  );
};

export const createSqliteJournalGraph = (database: SqliteDataGraphDatabase) => {
  database.exec(`
    CREATE TABLE IF NOT EXISTS journal_entries (
      id TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      gratitudes TEXT NOT NULL CHECK (json_valid(gratitudes))
    )
  `);
  return createSqliteDataGraphRuntime({
    database,
    mappings: [
      sqliteMapping({
        entity: JournalEntry,
        table: 'journal_entries',
        columns: { id: 'id', date: 'date', gratitudes: 'gratitudes' },
      }),
    ],
  });
};
