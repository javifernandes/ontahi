type Parameter = string | number | null;

export type SqliteTaskDatabase = {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...parameters: Parameter[]): unknown;
    all(...parameters: Parameter[]): unknown[];
    run(...parameters: Parameter[]): unknown;
  };
};

export const initialize = (database: SqliteTaskDatabase) =>
  database.exec(`
    CREATE TABLE IF NOT EXISTS ontahi_task_runs (
      task_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      source TEXT NOT NULL CHECK (json_valid(source)),
      PRIMARY KEY (task_id, run_id)
    );
    CREATE INDEX IF NOT EXISTS ontahi_task_runs_recent
      ON ontahi_task_runs (json_extract(source, '$.createdAt') DESC, task_id, run_id);
    CREATE TABLE IF NOT EXISTS ontahi_task_admissions (
      task_id TEXT NOT NULL,
      policy TEXT NOT NULL,
      admission_key TEXT NOT NULL,
      run_id TEXT NOT NULL,
      PRIMARY KEY (task_id, policy, admission_key)
    );
  `);

export const transact = <T>(database: SqliteTaskDatabase, work: () => T): T => {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      database.exec('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'SQLite Task Storage transaction failed.');
    }
    throw error;
  }
};
