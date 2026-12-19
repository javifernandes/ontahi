import {
  TRANSACTIONAL_EVENT_ACCEPTANCE,
  type TransactionalEventAcceptance,
  hasEntityMutationCondition,
  isJsonValue,
  materializeEntityMutationDelta,
  stringifyCanonicalJson,
  toEntityMutationGraphCommand,
  type DataGraphExecutionRuntime,
  type DataGraphObservationRuntime,
  type DataGraphTransactionCapability,
  type EntityMutationCommandExecutionRuntime,
  type GraphCommandSpec,
  type RelationshipCommandExecutionRuntime,
  type ManyToManyRelationshipCommandExecutionRuntime,
  type OrderedRelationshipCommandExecutionRuntime,
} from '@ontahi/core';
import { createSqlMappingRegistry, createSqlReadRuntime, type SqlEntityMapping } from '@ontahi/sql';
import { Cause, Effect, Schedule, Stream } from 'effect';

import { SqliteSavepointRollbackError } from '../transaction.js';

import { runSqliteCommand, SqliteDataGraphError } from './command.js';
import {
  normalizeSqliteRow,
  sqliteDialect,
  sqliteParameter,
  type SqliteDataGraphDatabase,
} from './database.js';
import { runSqliteManyToManyCommand } from './many-to-many-command.js';
import { runSqliteOrderedRelationshipCommand } from './ordered-relationship-command.js';
import { runSqliteRelationshipCommand } from './relationship-command.js';

export type SqliteDataGraphRuntime = DataGraphExecutionRuntime<SqliteDataGraphError> &
  EntityMutationCommandExecutionRuntime<SqliteDataGraphError> &
  RelationshipCommandExecutionRuntime<SqliteDataGraphError> &
  ManyToManyRelationshipCommandExecutionRuntime<SqliteDataGraphError> &
  OrderedRelationshipCommandExecutionRuntime<SqliteDataGraphError>;
export type SqliteTransactionDataGraphRuntime = SqliteDataGraphRuntime &
  DataGraphObservationRuntime<SqliteDataGraphError> &
  DataGraphTransactionCapability<SqliteDataGraphRuntime, SqliteDataGraphError>;

const connections = new WeakMap<
  SqliteDataGraphDatabase,
  ReturnType<typeof Effect.unsafeMakeSemaphore>
>();
export const connectionLock = (database: SqliteDataGraphDatabase) => {
  const existing = connections.get(database);
  if (existing) return existing;
  const lock = Effect.unsafeMakeSemaphore(1);
  connections.set(database, lock);
  return lock;
};

export const createSqliteDataGraphRuntime = ({
  database,
  mappings,
  observationIntervalMs = 250,
  atomicEvents,
}: {
  database: SqliteDataGraphDatabase;
  mappings: readonly SqlEntityMapping[];
  observationIntervalMs?: number;
  atomicEvents?: TransactionalEventAcceptance;
}): SqliteTransactionDataGraphRuntime => {
  if (!Number.isSafeInteger(observationIntervalMs) || observationIntervalMs <= 0)
    throw new TypeError('SQLite observation interval must be a positive integer in milliseconds.');
  const registry = createSqlMappingRegistry(mappings);
  const lock = connectionLock(database);
  const fail = (cause: unknown) =>
    cause instanceof SqliteDataGraphError
      ? cause
      : new SqliteDataGraphError('SQLite Data Graph operation failed.', 'execution_failed', cause);
  const statement = (sql: string) => Effect.try({ try: () => database.exec(sql), catch: fail });

  const createScopedRuntime = (
    ensureActive: () => void,
    invalidate = () => {},
  ): SqliteDataGraphRuntime => {
    const reads = createSqlReadRuntime({
      mappings,
      dialect: sqliteDialect,
      relationSelections: true,
      normalizeRow: normalizeSqliteRow,
      executeQuery: async <TRow extends Record<string, unknown>>({
        text,
        values,
      }: {
        text: string;
        values: unknown[];
      }) => {
        ensureActive();
        return { rows: database.prepare(text).all(...values.map(sqliteParameter)) as TRow[] };
      },
      Error: SqliteDataGraphError,
    });
    const runMutation = <TResult>(execute: () => TResult) =>
      Effect.try({
        try: () => {
          ensureActive();
          database.exec('SAVEPOINT ontahi_graph_command');
          try {
            const result = execute();
            database.exec('RELEASE SAVEPOINT ontahi_graph_command');
            return result;
          } catch (error) {
            try {
              database.exec('ROLLBACK TO SAVEPOINT ontahi_graph_command');
              database.exec('RELEASE SAVEPOINT ontahi_graph_command');
            } catch (rollbackError) {
              invalidate();
              throw new SqliteSavepointRollbackError(error, rollbackError);
            }
            throw error;
          }
        },
        catch: fail,
      });
    const runCommand = <TResult>(command: GraphCommandSpec<any, any, TResult>) =>
      runMutation(() => {
        const mapping = registry.get(command.root);
        if (!mapping)
          throw new SqliteDataGraphError(
            `Unmapped SQLite Entity ${command.root.name}.`,
            'invalid_command',
          );
        return runSqliteCommand(database, mapping, command);
      });
    return {
      ...reads,
      runCommand,
      runRelationshipCommand: command =>
        runMutation(() => runSqliteRelationshipCommand(database, mappings, command)),
      runManyToManyRelationshipCommand: command =>
        runMutation(() => runSqliteManyToManyCommand(database, mappings, command)),
      runOrderedRelationshipCommand: command =>
        runMutation(() => runSqliteOrderedRelationshipCommand(database, mappings, command)),
      runEntityMutationCommand: command =>
        Effect.try({
          try: () => {
            const mapping = mappings.find(
              candidate => candidate.entity.name === command.entityName,
            );
            if (!mapping)
              throw new SqliteDataGraphError(
                `Unmapped SQLite Entity ${command.entityName}.`,
                'invalid_command',
              );
            return {
              entity: mapping.entity,
              spec: toEntityMutationGraphCommand(mapping.entity, command),
            };
          },
          catch: fail,
        }).pipe(
          Effect.flatMap(({ entity, spec }) =>
            runCommand(spec).pipe(
              Effect.map(values => materializeEntityMutationDelta(entity, command, values)),
              Effect.mapError(error =>
                hasEntityMutationCondition(command) && error.reason === 'cardinality_mismatch'
                  ? new SqliteDataGraphError(
                      'Entity mutation condition was not satisfied.',
                      'entity_mutation_condition_not_met',
                      error,
                    )
                  : error,
              ),
            ),
          ),
        ),
    };
  };

  const reads = createScopedRuntime(() => {});
  const protect = <A, E>(work: Effect.Effect<A, E>) => lock.withPermits(1)(work);
  const transaction: SqliteTransactionDataGraphRuntime['transaction'] = work =>
    lock.withPermits(1)(
      Effect.uninterruptibleMask(restore =>
        statement('BEGIN IMMEDIATE').pipe(
          Effect.zipRight(
            Effect.suspend(() => {
              let active = true;
              const invalidate = () => {
                active = false;
              };
              const ensureActive = () => {
                if (!active || database.isTransaction === false) {
                  throw new SqliteDataGraphError(
                    'SQLite Data Graph transaction has ended.',
                    'execution_failed',
                  );
                }
              };
              const scoped = createScopedRuntime(ensureActive, invalidate);
              if (atomicEvents)
                Object.assign(scoped, {
                  [TRANSACTIONAL_EVENT_ACCEPTANCE]: {
                    ...atomicEvents,
                    accept: async (
                      emission: Parameters<TransactionalEventAcceptance['accept']>[0],
                    ) => {
                      ensureActive();
                      try {
                        return await atomicEvents.accept(emission);
                      } catch (cause) {
                        if (cause instanceof SqliteSavepointRollbackError) {
                          invalidate();
                          throw cause.original;
                        }
                        throw cause;
                      }
                    },
                  },
                });
              return restore(Effect.suspend(() => work(scoped))).pipe(
                Effect.tap(() =>
                  Effect.try({ try: ensureActive, catch: fail }).pipe(
                    Effect.zipRight(statement('COMMIT')),
                  ),
                ),
                Effect.catchAllCause(cause =>
                  statement('ROLLBACK').pipe(
                    Effect.matchEffect({
                      onFailure: error =>
                        Effect.failCause(Cause.sequential(cause, Cause.fail(error))),
                      onSuccess: () => Effect.failCause(cause),
                    }),
                  ),
                ),
                Effect.ensuring(Effect.sync(invalidate)),
              );
            }),
          ),
        ),
      ),
    );

  return {
    transaction,
    get: (query, params) => protect(reads.get(query, params)),
    run: (query, params) => protect(reads.run(query, params)),
    count: (query, params) => protect(reads.count(query, params)),
    stream: (query, params) =>
      Stream.fromEffect(protect(reads.run(query, params))).pipe(
        Stream.flatMap(Stream.fromIterable),
      ),
    observe: (query, params) =>
      Stream.repeatEffectWithSchedule(
        protect(reads.run(query, params)),
        Schedule.spaced(observationIntervalMs),
      ).pipe(
        Stream.map(rows => ({
          rows,
          key: isJsonValue(rows) ? stringifyCanonicalJson(rows) : undefined,
        })),
        Stream.changesWith(
          (previous, current) => previous.key !== undefined && previous.key === current.key,
        ),
        Stream.map(({ rows }) => rows),
      ),
    runCommand: command => transaction(runtime => runtime.runCommand(command)),
    runRelationshipCommand: command =>
      transaction(runtime => runtime.runRelationshipCommand(command)),
    runManyToManyRelationshipCommand: command =>
      transaction(runtime => runtime.runManyToManyRelationshipCommand(command)),
    runOrderedRelationshipCommand: command =>
      transaction(runtime => runtime.runOrderedRelationshipCommand(command)),
    runEntityMutationCommand: command =>
      transaction(runtime => runtime.runEntityMutationCommand(command)),
  };
};
