import { execFile } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { Effect } from 'effect';
import { expect, it, vi } from 'vitest';

import { defineTask, defineTaskExecution, defineTaskExecutionStep } from './definitions.js';
import { getTaskSnapshot, respondToTaskInteraction, startTask } from './facade.js';
import { createInProcessTaskRuntime } from './in-process-adapter.js';
import type { TaskStorage } from './types.js';

const run = Effect.runPromise;
const execute = promisify(execFile);
const restartPhaseTimeoutMs = 30_000;
const phase = process.env.ONTAHI_TASK_RESTART_PHASE;
const directory = process.env.ONTAHI_TASK_RESTART_DIRECTORY;

export const verifyTaskStorageRestart = (
  testUrl: string,
  createStorage: (directory: string) => TaskStorage,
  enabled = true,
) => {
  it.skipIf(Boolean(phase) || !enabled)(
    'resumes an open question exactly once across process restarts',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'ontahi-task-restart-'));
      try {
        const vitest = join(
          dirname(createRequire(import.meta.url).resolve('vitest/package.json')),
          'vitest.mjs',
        );
        const runPhase = (childPhase: string) =>
          execute(
            process.execPath,
            [
              vitest,
              'run',
              fileURLToPath(testUrl),
              '-t',
              'TaskStorage restart child',
              '--reporter=default',
            ],
            {
              env: {
                ...process.env,
                ONTAHI_TASK_RESTART_PHASE: childPhase,
                ONTAHI_TASK_RESTART_DIRECTORY: root,
              },
              // A fresh Vitest process must load the suite while CI runs package coverage.
              timeout: restartPhaseTimeoutMs,
            },
          );
        await runPhase('ask');
        await runPhase('answer');
        await runPhase('verify');
        expect(await readFile(join(root, 'completions.txt'), 'utf8')).toBe('Pepita\n');
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    3 * restartPhaseTimeoutMs + 10_000,
  );

  it.skipIf(!phase || !directory || !enabled)('TaskStorage restart child', async () => {
    const root = directory!;
    const task = defineTask({
      id: 'spike.ask-name',
      execution: defineTaskExecution({
        initial: () => ({ step: 'ask' }),
        steps: {
          ask: defineTaskExecutionStep({
            run: ({ state, response }) => {
              if (response && 'value' in response && typeof response.value === 'string') {
                const name = response.value;
                return Effect.promise(async () => {
                  await appendFile(join(root, 'completions.txt'), `${name}\n`);
                  return { kind: 'complete' as const, result: name };
                });
              }
              return Effect.succeed({
                kind: 'interaction',
                state,
                interaction: {
                  id: 'name',
                  kind: 'input',
                  prompt: '¿Cómo se llama?',
                  input: { type: 'string' },
                },
              });
            },
          }),
        },
      }),
      run: () => Effect.dieMessage('Expected checkpointed execution'),
    });
    const runtime = createInProcessTaskRuntime({
      storage: createStorage(root),
    });
    const ref = { taskId: task.id, runId: 'persisted-run' };
    const context = { actor: { kind: 'system' as const } };
    const respond = () =>
      run(
        respondToTaskInteraction(runtime, ref, { interactionId: 'name', value: 'Pepita' }, context),
      );
    const inspect = () => run(getTaskSnapshot(runtime, ref));

    if (phase === 'ask') {
      await run(
        startTask(
          runtime,
          task,
          {},
          { runId: ref.runId, trigger: { cause: 'system', actor: context.actor } },
        ),
      );
      await vi.waitFor(async () => {
        expect(await inspect()).toMatchObject({
          status: 'waiting',
          interaction: { id: 'name', kind: 'input' },
        });
      });
      return;
    }

    runtime.register?.(task);
    if (phase === 'answer') {
      expect(await inspect()).toMatchObject({ status: 'waiting', interaction: { id: 'name' } });
      const responses = await Promise.allSettled([respond(), respond()]);
      expect(
        responses.filter(response => response.status === 'fulfilled'),
        JSON.stringify(responses),
      ).toHaveLength(1);
      await vi.waitFor(async () => {
        expect(await inspect()).toMatchObject({ status: 'completed', result: 'Pepita' });
      });
      return;
    }

    expect(await inspect()).toMatchObject({ status: 'completed', result: 'Pepita' });
    await expect(respond()).rejects.toThrow();
  });
};
