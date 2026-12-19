import { graphSchema } from '@ontahi/core';
import { defineEvent, ontahi } from '@ontahi/core/runtime/server';
import {
  deferredTaskRuntimeName,
  taskEventWaitSubscriptionId,
} from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';
import type { Pool } from 'pg';

import {
  checkpointRef,
  verifyCheckpointPersistence,
} from '../../../sql/src/tasks/checkpoint-persistence.test-support.js';

import { failPostgresEventConsumption } from './entity-event-fault.test-support.js';

import { createPostgresEntityTasks } from './index.js';

export const verifyPostgresCheckpointPersistence = async (open: () => Pool) => {
  let now = 100;
  const Ready = defineEvent({
    id: 'PersistenceReportReady',
    version: 1,
    description: 'A retained Event for the checkpoint persistence contract.',
    payload: graphSchema.object({}),
  });
  const mount = async () => {
    const binding = await createPostgresEntityTasks({
      pool: open(),
      leaseMs: 10,
      now: () => now,
      retainedEvents: true,
    });
    ontahi({
      storage: binding.storage,
      entities: [binding.entity],
      tasks: binding.tasks,
      events: [Ready],
      eventRuntime: binding.eventRuntime,
    });
    return binding;
  };
  const [first, second] = await Promise.all([mount(), mount()]);
  const run = Effect.runPromise;
  const events = first.eventRuntime!;
  const faultPool = open();
  const subscription = taskEventWaitSubscriptionId(checkpointRef('event'), 'ready');

  await verifyCheckpointPersistence({
    first: first.checkpointPersistence,
    second: second.checkpointPersistence,
    async seed(ref, checkpoint) {
      await run(
        first.tasks.storage.create({
          ...ref,
          checkpoint,
          runtime: { name: deferredTaskRuntimeName },
        }),
      );
      if (checkpoint.eventWait) {
        await run(first.tasks.storage.update(ref, { status: 'waiting' }));
        await events.durableDelivery!.register({
          id: subscription,
          eventId: Ready.id,
          eventVersion: Ready.version,
          correlation: checkpoint.eventWait.correlation,
        });
      }
    },
    async moveBeforeRenewal() {
      now = 105;
    },
    async movePastOriginalDeadline() {
      now = 111;
    },
    async expireRenewedLease() {
      now = 115;
    },
    read: ref => run(first.tasks.storage.loadSource(ref)),
    async publishRetainedEvent() {
      return (await events.accept({ ...Ready.emit({}), correlation: { reportId: 'persistence' } }))
        .occurrenceId;
    },
    failAfterCheckpoint: () => failPostgresEventConsumption(faultPool),
    async delivery() {
      const [entry] = await events.deliveryInspection!.inspect(subscription, { limit: 1 });
      return { state: entry.state, attempt: entry.attempt, occurrenceId: entry.occurrenceId };
    },
  });
};
