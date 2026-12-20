import type { AnyEntityDefinition } from '@ontahi/core';
import {
  taskInteractionAccessDeniedFailure,
  validateTaskInteractionResponse,
  type AnyEventDeclaration,
  type TaskDefinition,
  type TaskFailure,
  type TaskInteractionResponse,
  type TaskInteractionResponseContext,
  type TaskRunIdentity,
  type TaskSnapshot,
  type TaskStorage,
} from '@ontahi/core/runtime/operation-host';
import { cloneJson } from '@ontahi/core/value/json';
import { createEntityTaskPersistence } from '@ontahi/sql/tasks/persistence';
import { Effect } from 'effect';

import {
  createIndexedDbEntityGraph,
  IndexedDbGraphConflict,
} from '../storage/indexed-db-entity-graph.js';

import { createBrowserEntityTaskWorker } from './entity-task-worker.js';

import { createIndexedDbTaskEvents } from '../storage/indexed-db-task-events.js';

type IndexedDbEntityTaskPersistence = ReturnType<
  typeof createEntityTaskPersistence<ReturnType<typeof createIndexedDbEntityGraph>>
>;

type IndexedDbEntityTaskBinding = Pick<
  IndexedDbEntityTaskPersistence,
  'storage' | 'entity' | 'checkpointPersistence'
> & {
  taskStorage: TaskStorage;
  registerTask(task: TaskDefinition<any, any>): void;
  transaction: ReturnType<typeof createIndexedDbTaskEvents>['transaction'];
  getRetainedEvent: ReturnType<typeof createIndexedDbTaskEvents>['get'];
  retainEvent: ReturnType<typeof createIndexedDbTaskEvents>['retain'];
  getEventConsumption: ReturnType<typeof createIndexedDbTaskEvents>['consumption'];
  respondToInteraction(
    ref: TaskRunIdentity,
    response: TaskInteractionResponse,
    context: TaskInteractionResponseContext,
  ): Effect.Effect<TaskSnapshot | undefined, TaskFailure>;
  runCheckpoint(ref: TaskRunIdentity): Effect.Effect<boolean, TaskFailure>;
  runNextCheckpoint(): Effect.Effect<TaskRunIdentity | undefined, TaskFailure>;
  runWorker(options?: { pollIntervalMs?: number }): Effect.Effect<never, TaskFailure>;
};

/** Experimental Entity-backed checkpoint execution in a dedicated IndexedDB namespace. */
export const createIndexedDbEntityTasks = ({
  tasks,
  entities = [],
  events: eventDeclarations = [],
  leaseMs = 3_000,
  now = Date.now,
  ...database
}: Parameters<typeof createIndexedDbEntityGraph>[0] & {
  readonly events?: readonly AnyEventDeclaration[];
  readonly entities?: readonly AnyEntityDefinition[];
  readonly tasks: readonly TaskDefinition<any, any>[];
  readonly leaseMs?: number;
  readonly now?: () => number;
}): IndexedDbEntityTaskBinding => {
  const storage = createIndexedDbEntityGraph(database);
  const declarations = new Map(eventDeclarations.map(event => [event.id, event]));
  const events = createIndexedDbTaskEvents(storage, declarations, now);
  const binding = createEntityTaskPersistence({
    storage,
    retainedEventDelivery: declarations.size ? events.delivery : undefined,
    leaseMs,
    now,
    isTransientConflict: error => error instanceof IndexedDbGraphConflict,
  });
  binding.storage.bindEntities([...entities, binding.entity, ...events.entities]);
  const worker = createBrowserEntityTaskWorker({ binding, tasks, declarations, leaseMs, now });

  const respondToInteraction: IndexedDbEntityTaskBinding['respondToInteraction'] = (
    ref,
    response,
    { actor },
  ) =>
    Effect.gen(function* () {
      const { status, checkpoint, trigger } = yield* binding.control.loadSource(ref);
      if (trigger.actor?.kind !== actor.kind || trigger.actor.id !== actor.id) {
        return yield* Effect.fail(taskInteractionAccessDeniedFailure(ref));
      }
      if (status !== 'waiting' || !checkpoint?.interaction) return undefined;
      yield* validateTaskInteractionResponse(ref, checkpoint.interaction, response);
      return yield* binding.control.claimInteraction(ref, response.interactionId, {
        version: 1,
        state: checkpoint.state,
        response: cloneJson(response),
      });
    });

  return {
    storage: binding.storage,
    entity: binding.entity,
    ...worker,
    transaction: events.transaction,
    getRetainedEvent: events.get,
    retainEvent: events.retain,
    getEventConsumption: events.consumption,
    respondToInteraction,
    checkpointPersistence: binding.checkpointPersistence,
  };
};
