import { graphSchema } from '@ontahi/core';
import {
  defineEvent,
  defineTask,
  defineTaskExecution,
  defineTaskExecutionStep,
  ontahi,
  type AnyEventDeclaration,
  type TaskDefinition,
  type TaskRunIdentity,
  type TaskRunSource,
  type TaskStorage,
} from '@ontahi/core/runtime/server';
import {
  deferredTaskRuntimeName,
  taskEventWaitSubscriptionId,
} from '@ontahi/core/runtime/server/tasks';
import { Deferred, Effect } from 'effect';
import { expect } from 'vitest';

import type { createEntityTasks } from './entity-storage.js';

type Binding = ReturnType<typeof createEntityTasks>;
type PilotTask = TaskDefinition<undefined, string>;
type Pilot = {
  legacy: TaskStorage;
  target: Binding;
  runLegacy: (
    task: PilotTask,
    ref: TaskRunIdentity,
    signal: AbortSignal,
    events?: readonly AnyEventDeclaration[],
  ) => Promise<boolean>;
  migrate: (taskId: string) => Promise<void>;
  failLegacyRetirement: () => Promise<() => Promise<void>>;
  expireStoppedLease?: (ref: TaskRunIdentity) => Promise<void>;
};

export const migratedEntityRun = (source: TaskRunSource) => {
  const { runtime } = source;
  const { executionLease: _lease, ...provider } = runtime ?? {};
  const normalized = runtime ? { ...source, runtime: provider } : source;
  return {
    id: JSON.stringify([source.taskId, source.runId]),
    status: source.status,
    createdAt: source.createdAt ?? source.updatedAt,
    actorKind: source.trigger.actor?.kind ?? null,
    actorId: source.trigger.actor?.id ?? null,
    subjectType: source.subject?.type ?? null,
    subjectId: source.subject?.id ?? null,
    timerDueAtMs: source.status === 'waiting' ? (source.checkpoint?.timer?.dueAtMs ?? null) : null,
    source: JSON.stringify(normalized),
  };
};

export const validateLegacyTransfer = (
  source: TaskRunSource,
  now: number,
  workerLeaseUntil?: number,
) => {
  const embeddedLease = source.runtime?.executionLease;
  if (
    (workerLeaseUntil !== undefined && workerLeaseUntil > now) ||
    (embeddedLease && !(Date.parse(embeddedLease.expiresAt) <= now))
  ) {
    throw new Error('A live legacy lease prevents migration.');
  }
  if (source.status === 'queued' || source.status === 'running' || source.status === 'waiting') {
    if (
      source.runtime?.name !== deferredTaskRuntimeName ||
      !source.checkpoint ||
      (source.checkpoint.eventWait && source.status !== 'waiting') ||
      source.checkpoint.eventOccurrence ||
      source.checkpoint.eventResume ||
      source.checkpoint.eventSettled
    )
      throw new Error(
        'The migration pilot cannot transfer this checkpoint or a consumed Event continuation.',
      );
  }
};

export const validateWaitingEventDeliveries = (deliveries: readonly { state: string }[]) => {
  if (deliveries.some(({ state }) => state !== 'pending'))
    throw new Error(
      'Migration requires pending Event deliveries without an in-flight or settled claim.',
    );
};

export async function verifyEntityTaskMigration(pilot: Pilot) {
  const run = Effect.runPromise;
  const live = await run(Deferred.make<void>());
  let preparations = 0;
  const task = defineTask<undefined, string>({
    id: 'Migration.prepareReport',
    execution: defineTaskExecution<
      undefined,
      { step: 'prepare' } | { step: 'finish'; draft: string },
      string
    >({
      initial: () => ({ step: 'prepare' }),
      steps: {
        prepare: defineTaskExecutionStep({
          run: () =>
            Effect.sync(() => {
              preparations += 1;
              return {
                kind: 'continue' as const,
                state: { step: 'finish', draft: 'retained draft' },
              };
            }),
        }),
        finish: defineTaskExecutionStep({
          run: ({ state }) =>
            Effect.gen(function* () {
              if (state.step !== 'finish')
                return yield* Effect.dieMessage('Missing migrated draft.');
              return { kind: 'complete' as const, result: state.draft };
            }),
        }),
      },
    }),
    run: () => Effect.dieMessage('Expected explicit checkpoint steps.'),
  });
  const legacyTask: PilotTask = {
    ...task,
    execution: {
      ...task.execution!,
      steps: {
        ...task.execution!.steps,
        finish: {
          run: () => Deferred.succeed(live, undefined).pipe(Effect.zipRight(Effect.never)),
        },
      },
    },
  };

  const { legacy, target } = pilot;
  const taskId = task.id;
  const active = { taskId, runId: 'original-active' };
  const completed = { taskId, runId: 'original-completed' };
  const activeKey = { key: 'monthly-running', policy: 'reuse-running' } as const;
  const completedKey = { key: 'monthly-completed', policy: 'skip-if-completed' } as const;
  const admitLegacy = legacy.admit;
  const admitTarget = target.tasks.storage.admit;
  if (!admitLegacy || !admitTarget) throw new Error('Expected atomic admission on both bindings.');

  const prior = { taskId, runId: 'historical-reuse' };
  await run(admitLegacy(prior, activeKey));
  await run(legacy.update(prior, { status: 'completed', result: 'historical report' }));

  await run(
    admitLegacy(
      {
        ...active,
        runtime: { name: deferredTaskRuntimeName },
        checkpoint: { version: 1, state: { step: 'prepare' } },
      },
      activeKey,
    ),
  );
  await run(admitLegacy(completed, completedKey));
  await run(legacy.update(completed, { status: 'completed', result: 'previous report' }));

  const app = ontahi({ storage: target.storage, entities: [target.entity], tasks: target.tasks });
  app.app.task.register(task);
  const abort = new AbortController();
  const executing = pilot.runLegacy(legacyTask, active, abort.signal);
  try {
    await Promise.race([
      run(Deferred.await(live).pipe(Effect.timeout('5 seconds'))),
      executing.then(() => {
        throw new Error('The legacy worker did not reach its second step.');
      }),
    ]);
    await expect(pilot.migrate(taskId)).rejects.toThrow('A live legacy lease prevents migration');
    await expect(run(target.runCheckpoint(active))).resolves.toBe(false);
    await expect(run(legacy.loadSource(active))).resolves.toMatchObject({
      status: 'running',
      checkpoint: { state: { step: 'finish', draft: 'retained draft' } },
    });
  } finally {
    abort.abort();
    await executing;
  }

  await pilot.expireStoppedLease?.(active);
  const restore = await pilot.failLegacyRetirement();
  try {
    await expect(pilot.migrate(taskId)).rejects.toThrow('forced migration rollback');
    await expect(
      run(Effect.either(target.tasks.storage.getSnapshot(active))),
    ).resolves.toMatchObject({
      _tag: 'Left',
      left: { reason: 'task_run_not_found' },
    });
    await expect(
      run(admitLegacy({ taskId, runId: 'after-rollback' }, activeKey)),
    ).resolves.toMatchObject({ created: false, source: active });
  } finally {
    await restore();
  }
  await pilot.migrate(taskId);
  // Re-running the pilot after a committed cutover must leave the destination unchanged.
  await pilot.migrate(taskId);
  await expect(run(Effect.either(legacy.loadSource(active)))).resolves.toMatchObject({
    _tag: 'Left',
  });

  const storage = target.tasks.storage;
  await expect(
    run(admitTarget({ taskId, runId: 'new-active-proposal' }, activeKey)),
  ).resolves.toMatchObject({ created: false, source: { ...active, status: 'running' } });
  await expect(
    run(admitTarget({ taskId, runId: 'new-completed-proposal' }, completedKey)),
  ).resolves.toMatchObject({
    created: false,
    source: { ...completed, status: 'completed', result: 'previous report' },
  });
  await expect(
    run(Effect.either(admitLegacy({ taskId, runId: 'stale-legacy-proposal' }, activeKey))),
  ).resolves.toMatchObject({ _tag: 'Left' });
  await expect(run(Effect.either(legacy.create(active)))).resolves.toMatchObject({ _tag: 'Left' });

  await expect(
    run(Effect.either(legacy.update(active, { status: 'completed', result: 'stale' }))),
  ).resolves.toMatchObject({ _tag: 'Left', left: { reason: 'task_run_not_found' } });
  const claims = await Promise.all([
    pilot.runLegacy(task, active, new AbortController().signal),
    run(target.runNextCheckpoint()),
  ]);
  expect(claims).toEqual([false, active]);
  await expect(run(storage.getSnapshot(prior))).resolves.toMatchObject({
    ...prior,
    status: 'completed',
    result: 'historical report',
  });
  expect(preparations).toBe(1);
  await expect(run(storage.getSnapshot(active))).resolves.toMatchObject({
    ...active,
    status: 'completed',
    result: 'retained draft',
  });
}

export async function verifyEntityTaskWaitingEventMigration(pilot: Pilot) {
  const run = Effect.runPromise;
  const Ready = defineEvent({
    id: 'MigrationReportReady',
    version: 1,
    description: 'A retained callback across a Task binding cutover.',
    payload: graphSchema.object({ report: graphSchema.string() }),
  });
  const eventDeclarations = [Ready];
  let resumed = 0;
  const task = defineTask<undefined, string>({
    id: 'Migration.awaitReport',
    execution: defineTaskExecution<undefined, { step: 'wait' }, string>({
      initial: () => ({ step: 'wait' }),
      steps: {
        wait: defineTaskExecutionStep({
          run: ({ state, event }) =>
            Effect.sync(() => {
              if (event) {
                resumed += 1;
                return { kind: 'complete', result: event.occurrenceId };
              }
              return {
                kind: 'event',
                state,
                event: {
                  id: 'report-ready',
                  declaration: Ready,
                  correlation: { requestId: 'report' },
                },
              };
            }),
        }),
      },
    }),
    run: () => Effect.dieMessage('Expected explicit Event wait.'),
  });

  const { legacy, target } = pilot;
  const legacyAdmit = legacy.admit;
  const targetAdmit = target.tasks.storage.admit;
  const runtime = target.eventRuntime;
  if (!legacyAdmit || !targetAdmit || !runtime?.durableDelivery || !runtime.deliveryInspection)
    throw new Error('Expected admission and shared retained Event storage.');
  const { durableDelivery, deliveryInspection } = runtime;
  const ref = { taskId: task.id, runId: 'original-event-wait' };
  const admission = { key: 'report-wait', policy: 'skip-if-completed' } as const;
  const controller = new AbortController();
  await run(
    legacyAdmit(
      {
        ...ref,
        runtime: { name: deferredTaskRuntimeName },
        checkpoint: { version: 1, state: { step: 'wait' } },
      },
      admission,
    ),
  );
  await expect(pilot.runLegacy(task, ref, controller.signal, eventDeclarations)).resolves.toBe(
    true,
  );
  // Let the previous worker register the wait before the Event arrives.
  await expect(pilot.runLegacy(task, ref, controller.signal, eventDeclarations)).resolves.toBe(
    false,
  );
  const source = await run(legacy.loadSource(ref));
  expect(source).toMatchObject({
    status: 'waiting',
    checkpoint: { eventWait: { id: 'report-ready', correlation: { requestId: 'report' } } },
  });

  const app = ontahi({
    storage: target.storage,
    entities: [target.entity],
    tasks: target.tasks,
    events: eventDeclarations,
    eventRuntime: runtime,
  });
  app.app.task.register(task);
  const subscription = taskEventWaitSubscriptionId(ref, 'report-ready');
  const heldTask = { ...task, id: 'Migration.awaitClaimedReport' };
  const heldRef = { taskId: heldTask.id, runId: 'legacy-claimed-delivery' };
  await run(
    legacy.create({
      ...heldRef,
      runtime: { name: deferredTaskRuntimeName },
      checkpoint: { version: 1, state: { step: 'wait' } },
    }),
  );
  await expect(
    pilot.runLegacy(heldTask, heldRef, controller.signal, eventDeclarations),
  ).resolves.toBe(true);
  await expect(
    pilot.runLegacy(heldTask, heldRef, controller.signal, eventDeclarations),
  ).resolves.toBe(false);
  const heldSubscription = taskEventWaitSubscriptionId(heldRef, 'report-ready');

  const occurrence = await runtime.accept({
    ...Ready.emit({ report: 'original' }),
    correlation: { requestId: 'report' },
  });
  const heldClaim = await durableDelivery.claim(heldSubscription, {
    consumerId: 'legacy-event-consumer',
    leaseMs: 60_000,
  });
  if (!heldClaim) throw new Error('Expected a separate in-flight Event delivery.');
  try {
    await expect(pilot.migrate(heldRef.taskId)).rejects.toThrow(
      'without an in-flight or settled claim',
    );
    await expect(run(legacy.getSnapshot(heldRef))).resolves.toMatchObject({ status: 'waiting' });
    await expect(
      run(Effect.either(target.tasks.storage.getSnapshot(heldRef))),
    ).resolves.toMatchObject({
      _tag: 'Left',
      left: { reason: 'task_run_not_found' },
    });
    await expect(
      deliveryInspection.inspect(heldSubscription, { limit: 10 }),
    ).resolves.toMatchObject([{ state: 'claimed', occurrenceId: occurrence.occurrenceId }]);
  } finally {
    await durableDelivery.release(heldClaim);
  }
  const deliveries = () => deliveryInspection.inspect(subscription, { limit: 10 });
  const pending = await deliveries();
  expect(pending).toMatchObject([
    { occurrenceId: occurrence.occurrenceId, state: 'pending', attempt: 0 },
  ]);
  await expect(run(target.runCheckpoint(ref))).resolves.toBe(false);

  const restore = await pilot.failLegacyRetirement();
  try {
    await expect(pilot.migrate(ref.taskId)).rejects.toThrow('forced migration rollback');
    await expect(run(legacy.loadSource(ref))).resolves.toEqual(source);
    await expect(deliveries()).resolves.toEqual(pending);
  } finally {
    await restore();
  }

  await pilot.migrate(ref.taskId);
  const migrated = await run(target.tasks.storage.loadSource(ref));
  expect(migrated).toMatchObject({ ...ref, status: 'waiting', checkpoint: source.checkpoint });
  await expect(deliveries()).resolves.toEqual(pending);
  await expect(run(targetAdmit({ ...ref, runId: 'duplicate' }, admission))).resolves.toMatchObject({
    source: ref,
    created: false,
  });

  const claims = await Promise.all([
    pilot.runLegacy(task, ref, controller.signal, eventDeclarations),
    run(target.runNextCheckpoint()),
  ]);
  expect(claims).toEqual([false, ref]);
  await expect(run(target.runNextCheckpoint())).resolves.toBeUndefined();
  expect(resumed).toBe(1);
  await expect(deliveries()).resolves.toMatchObject([
    {
      deliveryId: pending[0].deliveryId,
      occurrenceId: occurrence.occurrenceId,
      state: 'acknowledged',
      attempt: 1,
    },
  ]);
  await expect(run(target.tasks.storage.getSnapshot(ref))).resolves.toMatchObject({
    ...ref,
    status: 'completed',
    result: occurrence.occurrenceId,
  });
}
