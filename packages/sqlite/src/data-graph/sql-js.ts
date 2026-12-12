import type { SqliteDataGraphDatabase, SqliteGraphParameter } from './database.js';

type SqlJsDatabase = {
  run(sql: string): unknown;
  prepare(sql: string): {
    bind(parameters: SqliteGraphParameter[]): unknown;
    step(): boolean;
    getAsObject(): Record<string, unknown>;
    free(): unknown;
  };
  getRowsModified(): number;
};

/** Adapt a host-owned sql.js database without importing the WASM loader into the Node adapter. */
export const sqliteDatabaseFromSqlJs = (database: SqlJsDatabase): SqliteDataGraphDatabase => ({
  exec: sql => {
    database.run(sql);
  },
  prepare: sql => {
    const execute = <T>(
      parameters: SqliteGraphParameter[],
      read: (statement: ReturnType<SqlJsDatabase['prepare']>) => T,
    ): T => {
      const statement = database.prepare(sql);
      try {
        if (parameters.length) statement.bind(parameters);
        return read(statement);
      } finally {
        statement.free();
      }
    };
    return {
      all: (...parameters) =>
        execute(parameters, statement => {
          const rows: Record<string, unknown>[] = [];
          while (statement.step()) rows.push(statement.getAsObject());
          return rows;
        }),
      run: (...parameters) =>
        execute(parameters, statement => {
          statement.step();
          return { changes: database.getRowsModified() };
        }),
    };
  },
});
