import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { SessionMessageEntry } from '@earendil-works/pi-coding-agent';
import { assistant } from '@ontahi/core/runtime/server';
import { expect, it } from 'vitest';

import { piSnapshot, questionResult } from './snapshot.js';

const question = assistant.question();
const entry = (id: string, message: SessionMessageEntry['message']): SessionMessageEntry => ({
  type: 'message',
  id,
  parentId: null,
  timestamp: '2026-12-10T00:00:00Z',
  message,
});
const user = entry('user', { role: 'user', content: 'Make a class.', timestamp: 1 });
const model = (content: AssistantMessage['content'], stopReason: AssistantMessage['stopReason']) =>
  entry('model', {
    role: 'assistant',
    content,
    stopReason,
    api: 'openai-completions',
    provider: 'deepseek',
    model: 'deepseek-flash',
    timestamp: 2,
    usage: {
      input: 10,
      output: 7,
      cacheRead: 2,
      cacheWrite: 1,
      totalTokens: 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  });
const call = {
  type: 'toolCall' as const,
  id: 'question',
  name: question.tool.name,
  arguments: { question: 'What name?' },
};

it('recovers a lone pending question and correlates its persisted answer to the same turn', () => {
  const asked = model([call], 'toolUse');
  const pending = piSnapshot([user, asked], question, false, undefined, '');
  expect(pending.question).toEqual({ id: 'question', callId: 'question', text: 'What name?' });
  expect(pending.finished).toBe(false);

  const answered = entry('response', questionResult(call.name, call.id, 'Pepita'));
  const finished = piSnapshot(
    [user, asked, answered, model([{ type: 'text', text: 'Done.' }], 'stop')],
    question,
    false,
    undefined,
    '',
  );
  expect(finished.turnId).toBe(pending.turnId);
  expect(finished.question).toBeNull();
  expect(finished.finished).toBe(true);
  expect(finished.messages.map(({ text, turnId }) => [text, turnId])).toEqual([
    ['Make a class.', 'user'],
    ['What name?', 'user'],
    ['Pepita', 'user'],
    ['Done.', 'user'],
  ]);
  expect(finished.usage?.map(usage => usage.inputTokens)).toEqual([13, 13]);
});

it('does not reconstruct ambiguous or invalid pending tool calls', () => {
  const other = { ...call, id: 'edit', name: 'edit' };
  const invalid = { ...call, arguments: {} };
  for (const calls of [[call, other], [other], [invalid]]) {
    const state = piSnapshot([user, model(calls, 'toolUse')], question, false, undefined, '');
    expect(state.question).toBeNull();
    expect(state.finished).toBe(false);
  }
});
