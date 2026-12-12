import {
  createSqliteDataGraphRuntime,
  sqliteDatabaseFromSqlJs,
  sqliteMapping,
} from '@ontahi/sqlite/data-graph';
import initSqlJs, { type Database } from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';

import { JournalEntry } from './entities/journal-entry.js';

export const openSqliteJournalGraph = async () => {
  const SQLite = await initSqlJs({ locateFile: () => wasmUrl });
  return createSqliteJournalGraph(new SQLite.Database());
};

export const createSqliteJournalGraph = (connection: Database) => {
  const database = sqliteDatabaseFromSqlJs(connection);
  database.exec(`
    CREATE TABLE journal_entries (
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
