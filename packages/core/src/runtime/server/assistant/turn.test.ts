import { Effect, Either } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { graphSchema } from '../../../data-graph/index.js';
import { invalidTaskProgressFailure } from '../tasks/failures.js';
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
      input: assistant.nativeInput(),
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

  it('supplies the default projected question and accepts the call as an input Interaction', async () => {
    const execution = assistant.turn({
      start: ({ questionTool }) => {
        expect(questionTool).toEqual(assistant.question().tool);
        return Effect.succeed({
          kind: 'input',
          request: {
            kind: 'tool',
            id: 'ask',
            name: 'ask_question',
            arguments: { question: 'Name?' },
          },
        });
      },
      resume: () => Effect.dieMessage('Unexpected engine resume'),
    });
    const args = { input: {}, context, state: execution.initial({}) };
    await expect(Effect.runPromise(execution.steps.start!.run(args))).resolves.toMatchObject({
      kind: 'interaction',
      interaction: { id: 'ask', prompt: 'Name?', input: { type: 'string' } },
    });
  });

  it('omits the default tool and refuses a wait when questions are disabled', async () => {
    const execution = assistant.turn({
      input: false,
      start: ({ questionTool }) => {
        expect(questionTool).toBeUndefined();
        return Effect.succeed({
          kind: 'input',
          request: { kind: 'native', id: 'ask', prompt: 'Name?' },
        });
      },
      resume: () => Effect.dieMessage('Unexpected engine resume'),
    });
    const args = { input: {}, context, state: execution.initial({}) };
    await expect(
      Effect.runPromise(execution.steps.start!.run(args).pipe(Effect.either)),
    ).resolves.toMatchObject({
      _tag: 'Left',
      left: { message: 'Assistant questions are disabled.' },
    });
  });

  it('binds a conversation and forwards its progress and text reply', async () => {
    const messages = [{ id: 'part', text: 'Thinking…' }];
    const progress = vi.fn(context.progress);
    const resume = vi.fn(async () => null);
    const execution = assistant.turn({
      conversation: {
        async send(text: string, run, report, signal) {
          expect(text).toBe('Create a class');
          expect(run).toEqual({ taskId: context.taskId, runId: context.runId });
          expect(signal.aborted).toBe(false);
          await report({
            phase: 'responding',
            messages,
            usage: [{ provider: 'fixture', model: 'test', inputTokens: 4, outputTokens: 2 }],
          });
          return { id: 'ask', text: 'Name?' };
        },
        resume,
      },
    });
    const text = 'Create a class';
    const args = { input: text, context: { ...context, progress }, state: execution.initial(text) };
    const pending = await Effect.runPromise(execution.steps.start!.run(args));
    expect(progress).toHaveBeenCalledWith({
      phase: 'responding',
      message: JSON.stringify(messages),
      resourceEvidence: {
        visibility: 'summary',
        resources: [expect.objectContaining({ inputTokens: 4, outputTokens: 2 })],
      },
    });
    if (pending.kind !== 'interaction') throw new Error('Expected a pending Interaction.');
    const reply = { interactionId: 'ask', value: 'Pepita' };
    await expect(
      Effect.runPromise(
        execution.steps.respond!.run({
          ...args,
          state: pending.state,
          response: reply,
        }),
      ),
    ).resolves.toEqual({ kind: 'complete', result: true });
    expect(resume).toHaveBeenCalledExactlyOnceWith(
      { taskId: context.taskId, runId: context.runId },
      { ...reply, replyTo: 'ask' },
      expect.any(Function),
      expect.any(AbortSignal),
    );
  });

  it.each(['start', 'respond'] as const)('preserves progress failures during %s', async step => {
    const failure = invalidTaskProgressFailure(context.taskId, 'Invalid phase.');
    const execution = assistant.turn({
      conversation: {
        async send(_text: string, _run, report) {
          if (step === 'start') await report({ phase: 'invalid', messages: [] });
          return { id: 'ask', text: 'Name?' };
        },
        async resume(_run, _reply, report) {
          await report({ phase: 'invalid', messages: [] });
          return null;
        },
      },
    });
    const args = {
      input: 'Create a class',
      state: execution.initial('Create a class'),
      context: { ...context, progress: () => Effect.fail(failure) },
    };
    const run = Effect.flatMap(execution.steps.start!.run(args), pending => {
      if (pending.kind !== 'interaction') throw new Error('Expected a pending Interaction.');
      return execution.steps.respond!.run({
        ...args,
        state: pending.state,
        response: { interactionId: 'ask', value: 'Pepita' },
      });
    });
    await expect(Effect.runPromise(Effect.either(run))).resolves.toEqual(Either.left(failure));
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
