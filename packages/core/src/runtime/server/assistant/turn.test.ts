import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { graphSchema } from '../../../data-graph/index.js';
import type { TaskExecutionStepContext } from '../tasks/types.js';

import { assistant, type AssistantReply, type AssistantTurnOutcome } from './index.js';

const context: TaskExecutionStepContext = {
  taskId: 'Conversation.send',
  runId: 'original-run',
  trigger: { cause: 'system' },
  progress: progress =>
    Effect.succeed({
      taskId: 'Conversation.send',
      runId: 'original-run',
      status: 'running',
      updatedAt: '2026-01-01T00:00:00Z',
      progress,
    }),
  sleep: () => Effect.void,
};

const input = assistant.input({
  name: 'ask_student',
  description: 'Ask for the class name.',
  arguments: graphSchema.object({ question: graphSchema.nonEmptyString() }),
  prompt: ({ question }) => question,
});

describe('assistant.turn', () => {
  it('keeps private correlation in the checkpoint and delivers only a matching text reply', async () => {
    const resume = vi.fn(({ reply }: { reply: AssistantReply }) =>
      Effect.succeed<AssistantTurnOutcome<string>>({ kind: 'complete', result: reply.value }),
    );
    const execution = assistant.turn({
      input,
      start: () =>
        Effect.succeed({
          kind: 'input',
          request: {
            kind: 'native',
            id: 'public-question',
            replyTo: 'private-call',
            prompt: 'Name?',
          },
        }),
      resume,
    });
    const first = { input: {}, state: execution.initial({}), context };
    const pending = await Effect.runPromise(execution.steps.start!.run(first));
    expect(pending).toEqual({
      kind: 'interaction',
      state: { step: 'respond', interactionId: 'public-question', replyTo: 'private-call' },
      interaction: { id: 'public-question', prompt: 'Name?', input: { type: 'string' } },
    });
    if (pending.kind !== 'interaction') throw new Error('Expected a pending Interaction.');
    const reloaded = { input: {}, state: pending.state, context };
    const attempt = (response?: { interactionId: string; value: string | number }) =>
      Effect.runPromise(
        execution.steps.respond!.run({ ...reloaded, response }).pipe(Effect.either),
      );
    await expect(attempt({ interactionId: 'stale', value: 'Pepita' })).resolves.toMatchObject({
      _tag: 'Left',
      left: { reason: 'task_interaction_mismatch' },
    });
    await expect(attempt({ interactionId: 'public-question', value: 3 })).resolves.toMatchObject({
      _tag: 'Left',
      left: { reason: 'invalid_task_interaction_response' },
    });
    await expect(attempt()).resolves.toMatchObject({
      _tag: 'Left',
      left: { reason: 'invalid_task_interaction_response' },
    });
    expect(resume).not.toHaveBeenCalled();
    await expect(
      attempt({ interactionId: 'public-question', value: 'Pepita' }),
    ).resolves.toMatchObject({
      _tag: 'Right',
      right: { kind: 'complete', result: 'Pepita' },
    });
    expect(resume).toHaveBeenCalledExactlyOnceWith({
      input: {},
      context,
      reply: { interactionId: 'public-question', replyTo: 'private-call', value: 'Pepita' },
    });
  });

  it('rejects invalid tool arguments without publishing a wait', async () => {
    const execution = assistant.turn({
      input,
      start: () =>
        Effect.succeed({
          kind: 'input',
          request: { kind: 'tool', id: 'ask', name: 'ask_student', arguments: { question: 3 } },
        }),
      resume: () => Effect.dieMessage('Unexpected engine resume'),
    });
    await expect(
      Effect.runPromise(
        execution.steps
          .start!.run({
            input: {},
            state: execution.initial({}),
            context,
          })
          .pipe(Effect.either),
      ),
    ).resolves.toMatchObject({
      _tag: 'Left',
      left: { reason: 'invalid_task_interaction' },
    });
  });
});
