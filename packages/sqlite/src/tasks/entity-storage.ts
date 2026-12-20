import { createEntityTasks, type EntityTaskBinding } from '@ontahi/sql/tasks';
import { Effect } from 'effect';

import {
  createSqliteDataGraphStorage,
  type SqliteDataGraphDatabase,
  type SqliteDataGraphStorage,
} from '../data-graph/index.js';
import { connectionLock } from '../data-graph/runtime.js';
import type { SqliteEventDatabase } from '../events/database.js';
import { createSqliteEventRuntime, createSqliteTaskWorkerEventRuntime } from '../events/runtime.js';

import {
  initializeSqliteEntityTaskTables,
  isSqliteEntityTaskConflict,
} from './entity-persistence.js';

type Options = {
  leaseMs?: number;
  now?: () => number;
} & (
  | { database: SqliteDataGraphDatabase; retainedEvents?: false }
  | { database: SqliteDataGraphDatabase & SqliteEventDatabase; retainedEvents: true }
);

/** Opt-in SQLite persistence for explicit checkpoints, driven by known run identity. */
export const createSqliteEntityTasks = (
  options: Options,
): EntityTaskBinding<SqliteDataGraphStorage> => {
  const { database, leaseMs, now } = options;
  initializeSqliteEntityTaskTables(database);
  const retainedEvents = options.retainedEvents
    ? {
        runtime: createSqliteEventRuntime({
          database: options.database,
          serialize: work =>
            Effect.runPromise(connectionLock(database).withPermits(1)(Effect.sync(work))),
        }),
        scoped: createSqliteTaskWorkerEventRuntime(options.database),
      }
    : undefined;
  if (retainedEvents) {
    retainedEvents.runtime = {
      ...retainedEvents.runtime,
      capabilities: {
        ...retainedEvents.runtime.capabilities,
        atomicPublication: true,
      },
    };
  }
  const storage = createSqliteDataGraphStorage({
    database,
    atomicEvents: retainedEvents && {
      runtime: retainedEvents.runtime,
      accept: retainedEvents.scoped.accept,
    },
  });
  return createEntityTasks({
    storage,
    retainedEvents: retainedEvents && {
      runtime: retainedEvents.runtime,
      transaction: work =>
        storage.createRuntime().transaction(graph => work(graph, retainedEvents.scoped)),
    },
    leaseMs,
    now,
    isTransientConflict: isSqliteEntityTaskConflict,
  });
};
