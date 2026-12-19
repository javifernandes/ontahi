import type { DataGraphTransactionCapability } from '@ontahi/core';
import { Effect } from 'effect';

import { PostgresDataGraphError } from './runtime-error.js';

export type PostgresTransactionClient = {
  query: (statement: string) => Promise<{ command: string }>;
  release: (error?: Error) => void;
};

type PostgresTransactionConnectionPool = {
  connect: () => Promise<PostgresTransactionClient>;
};

const transactionError = (message: string, cause: unknown) =>
  new PostgresDataGraphError(message, 'execution_failed', cause);

const executeTransactionStatement = (
  client: PostgresTransactionClient,
  statement: 'BEGIN ISOLATION LEVEL READ COMMITTED' | 'COMMIT' | 'ROLLBACK',
) =>
  Effect.tryPromise({
    try: async () => {
      const { command } = await client.query(statement);
      if (statement === 'COMMIT' && command !== 'COMMIT') {
        throw new Error(`PostgreSQL returned ${command} instead of COMMIT.`);
      }
    },
    catch: cause =>
      transactionError(`PostgreSQL transaction ${statement.toLowerCase()} failed.`, cause),
  }).pipe(Effect.asVoid);

export const createPostgresTransactionCapability = <TRuntime>(
  pool: PostgresTransactionConnectionPool,
  createRuntime: (client: PostgresTransactionClient, isActive: () => boolean) => TRuntime,
): DataGraphTransactionCapability<TRuntime, PostgresDataGraphError> => {
  const discarded = new WeakMap<PostgresTransactionClient, Error>();
  return {
    transaction: work =>
      Effect.acquireUseRelease(
        Effect.tryPromise({
          try: () => pool.connect(),
          catch: cause => transactionError('PostgreSQL transaction connection failed.', cause),
        }),
        client =>
          Effect.uninterruptibleMask(restore => {
            let active = true;
            const rollback = executeTransactionStatement(client, 'ROLLBACK').pipe(
              Effect.tapError(error => Effect.sync(() => discarded.set(client, error))),
            );
            return executeTransactionStatement(client, 'BEGIN ISOLATION LEVEL READ COMMITTED').pipe(
              Effect.zipRight(
                restore(Effect.suspend(() => work(createRuntime(client, () => active)))).pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      active = false;
                    }),
                  ),
                  Effect.matchCauseEffect({
                    onFailure: cause =>
                      rollback.pipe(Effect.exit, Effect.zipRight(Effect.failCause(cause))),
                    onSuccess: result =>
                      executeTransactionStatement(client, 'COMMIT').pipe(
                        Effect.onError(() => rollback.pipe(Effect.ignore)),
                        Effect.as(result),
                      ),
                  }),
                ),
              ),
            );
          }),
        client =>
          Effect.sync(() => {
            const error = discarded.get(client);
            discarded.delete(client);
            if (error) client.release(error);
            else client.release();
          }),
      ),
  };
};
