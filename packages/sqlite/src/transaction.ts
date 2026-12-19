export const transact = <T>(database: { exec(sql: string): void }, work: () => T): T => {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      database.exec('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], 'SQLite transaction failed.');
    }
    throw error;
  }
};

export class SqliteSavepointRollbackError extends AggregateError {
  constructor(
    readonly original: unknown,
    rollback: unknown,
  ) {
    super([original, rollback], 'SQLite savepoint rollback failed.');
  }
}
