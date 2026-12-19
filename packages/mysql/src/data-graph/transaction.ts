import type { DataGraphTransactionCapability } from '@ontahi/core';
import { Effect } from 'effect';
import type { Pool, PoolConnection } from 'mysql2/promise';

import { MysqlDataGraphError, mysqlError } from './runtime-error.js';

const statement = (client: PoolConnection, sql: string) =>
  Effect.tryPromise({
    try: () => client.query(sql),
    catch: mysqlError,
  }).pipe(Effect.asVoid, Effect.uninterruptible);

export type MysqlTransactionLock = {
  acquire: (client: PoolConnection) => Promise<void>;
  release: (client: PoolConnection) => Promise<void>;
};

export const createMysqlTransactionCapability = <TRuntime>(
  pool: Pick<Pool, 'getConnection'>,
  createRuntime: (client: PoolConnection, isActive: () => boolean) => TRuntime,
  lock?: MysqlTransactionLock,
): DataGraphTransactionCapability<TRuntime, MysqlDataGraphError> => ({
  transaction: work =>
    Effect.acquireUseRelease(
      Effect.tryPromise({
        try: async () => {
          const client = await pool.getConnection();
          try {
            await lock?.acquire(client);
            return client;
          } catch (cause) {
            client.destroy();
            throw cause;
          }
        },
        catch: mysqlError,
      }),
      client => {
        const rollback = statement(client, 'ROLLBACK').pipe(
          Effect.catchAll(error =>
            Effect.sync(() => client.destroy()).pipe(Effect.zipRight(Effect.fail(error))),
          ),
        );
        let active = true;
        return statement(client, 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED').pipe(
          Effect.zipRight(statement(client, 'START TRANSACTION')),
          Effect.zipRight(
            Effect.suspend(() => work(createRuntime(client, () => active))).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  active = false;
                }),
              ),
            ),
          ),
          Effect.flatMap(value => statement(client, 'COMMIT').pipe(Effect.as(value))),
          Effect.onError(() => rollback.pipe(Effect.orDie)),
        );
      },
      client =>
        Effect.promise(async () => {
          try {
            await lock?.release(client);
          } catch {
            client.destroy();
          } finally {
            client.release();
          }
        }),
    ),
});
