import {
  defineTask,
  defineTaskExecution,
  defineTaskExecutionStep,
  ontahi,
  type TaskDefinition,
  type TaskRunIdentity,
  type TaskRunSource,
  type TaskStorage,
} from '@ontahi/core/runtime/server';
import { deferredTaskRuntimeName } from '@ontahi/core/runtime/server/tasks';
import { Deferred, Effect } from 'effect';
import { expect } from 'vitest';

import type { createEntityTasks } from './entity-storage.js';

type Binding = ReturnType<typeof createEntityTasks>;
type PilotTask = TaskDefinition<undefined, string>;
type Pilot = {
  legacy: TaskStorage;
  target: Binding;
  runLegacy: (task: PilotTask, ref: TaskRunIdentity, signal: AbortSignal) => Promise<boolean>;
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
      source.checkpoint.eventWait ||
      source.checkpoint.eventResume
    )
      throw new Error(
        'The migration pilot only transfers explicit SQL checkpoints without Event delivery state.',
      );
  }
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
