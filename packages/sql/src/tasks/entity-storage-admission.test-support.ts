import { field, graphSchema } from '@ontahi/core';
import {
  createSystemTaskTrigger,
  defineTaskExecution,
  defineTaskExecutionStep,
  entity,
  ontahi,
  type TaskRunRef,
} from '@ontahi/core/runtime/server';
import { Effect } from 'effect';
import { expect } from 'vitest';

import type { createEntityTasks } from './entity-storage.js';

type Binding = ReturnType<typeof createEntityTasks>;
type Input = { key: string; mode: 'complete' | 'ambiguous' };

const run = Effect.runPromise;

export async function verifyEntityTaskAdmission(open: () => Binding | Promise<Binding>) {
  for (const policy of ['reuse-running', 'skip-if-completed'] as const) {
    const name =
      policy === 'reuse-running' ? 'ReuseEntityTaskAdmission' : 'SkipEntityTaskAdmission';
    // Each host binds its own declaration to the same persistent execution and admission Entities.
    const mount = async () => {
      const binding = await open();
      const Job = entity({
        name,
        fields: { id: field.id() },
        operations: ({ operation }) => ({
          submit: operation({
            input: graphSchema.object({
              key: graphSchema.string(),
              mode: field.enum(['complete', 'ambiguous']),
            }),
            durable: {
              runtime: 'in-process',
              trigger: createSystemTaskTrigger({ actor: { kind: 'system' } }),
              idempotency: { policy, key: input => input.key },
              execution: defineTaskExecution<Input, { step: 'finish' }, string>({
                initial: () => ({ step: 'finish' }),
                steps: {
                  finish: defineTaskExecutionStep({
                    run: ({ input }) =>
                      Effect.gen(function* () {
                        if (input.mode === 'ambiguous')
                          return yield* Effect.fail({
                            reason: 'task_effect_outcome_ambiguous',
                            message: 'The fixture cannot determine the previous effect outcome.',
                          });
                        return { kind: 'complete' as const, result: input.key };
                      }),
                  }),
                },
              }),
            },
            run: () => Effect.dieMessage('Expected checkpoint execution'),
          }),
        }),
      });
      const app = ontahi({
        storage: binding.storage,
        entities: [binding.entity, Job],
        tasks: binding.tasks,
      });
      const operation = app.resolveOperation(`${name}.submit`);
      if (!operation) throw new Error('Missing admission fixture Operation.');
      return {
        ...binding,
        start: async (key: string, mode: Input['mode'] = 'complete') => {
          const result = await app.invokeOperation(operation, { key, mode });
          if (!result.ok) throw new Error(`Admission fixture failed: ${JSON.stringify(result)}`);
          return result.value as TaskRunRef;
        },
      };
    };

    const first = await mount();
    const second = await mount();
    const compete = async (key: string) => {
      const starts = await Promise.all([first.start(key), second.start(key)]);
      expect(starts.map(start => start.admission).sort()).toEqual(['created', 'reused']);
      expect(starts[0].runId).toBe(starts[1].runId);
      return { taskId: starts[0].taskId, runId: starts[0].runId };
    };
    const original = await compete('report');
    const initialRuns = await run(first.tasks.storage.listRecent(50));
    expect(
      initialRuns.filter(item => item.taskId === original.taskId).map(item => item.runId),
    ).toEqual([original.runId]);
    await expect(run(first.runCheckpoint(original))).resolves.toBe(true);

    const reopened = await mount();
    if (policy === 'skip-if-completed') {
      const replay = await reopened.start('report');
      expect(replay).toMatchObject({ ...original, admission: 'already-completed' });
    } else {
      const replacement = await compete('report');
      expect(replacement.runId).not.toBe(original.runId);
      await expect(reopened.start('report')).resolves.toMatchObject({
        ...replacement,
        admission: 'reused',
      });
    }

    const ambiguous = await reopened.start('uncertain', 'ambiguous');
    await expect(run(second.runCheckpoint(ambiguous))).resolves.toBe(true);
    await expect(run(first.tasks.storage.getSnapshot(ambiguous))).resolves.toMatchObject({
      status: 'failed',
      error: { code: 'task_effect_outcome_ambiguous' },
    });
    await expect(first.start('uncertain')).resolves.toMatchObject({
      taskId: ambiguous.taskId,
      runId: ambiguous.runId,
      admission: 'reconciliation-required',
    });
  }

  const binding = await open();
  // Bind the private admission Entity without registering a worker.
  ontahi({ storage: binding.storage, entities: [binding.entity], tasks: binding.tasks });
  const control = binding.tasks.storage;
  if (!control.admit) throw new Error('Missing atomic admission');
  const existing = { taskId: 'AdmissionRollback', runId: 'already-created' };
  const policy = { key: 'rollback', policy: 'reuse-running' } as const;
  await run(control.create(existing));
  const failed = await run(Effect.either(control.admit(existing, policy)));
  expect(failed).toMatchObject({ _tag: 'Left', left: { reason: 'task_run_already_exists' } });
  // If the failed transaction leaked an admission, it would point at the existing queued run.
  const next = { ...existing, runId: 'fresh' };
  await expect(run(control.admit(next, policy))).resolves.toMatchObject({
    created: true,
    source: next,
  });
  await run(
    control.update(next, {
      status: 'cancelled',
      error: { code: 'task_effect_outcome_ambiguous', message: 'External outcome still unknown.' },
    }),
  );
  await expect(
    run(control.admit({ ...next, runId: 'do-not-repeat' }, policy)),
  ).resolves.toMatchObject({
    created: false,
    source: { ...next, status: 'cancelled' },
  });
}
