import type { SqliteDataGraphDatabase, SqliteGraphParameter } from './database.js';

type SqliteWasmDatabase = {
  exec(options: { sql: string; bind?: SqliteGraphParameter[] }): unknown;
  selectObjects(sql: string, bind: SqliteGraphParameter[]): unknown[];
  changes(): number | bigint;
};

/** Adapt a host-owned SQLite WASM OO1 connection, including OPFS databases. */
export const sqliteDatabaseFromWasm = (database: SqliteWasmDatabase): SqliteDataGraphDatabase => ({
  exec: sql => {
    database.exec({ sql });
  },
  prepare: sql => ({
    all: (...bind) => database.selectObjects(sql, bind),
    run: (...bind) => {
      database.exec({ sql, bind });
      return { changes: database.changes() };
    },
  }),
});
