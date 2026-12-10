import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AssistantMessage } from '@earendil-works/pi-ai';
import type {
  AgentSessionEventListener,
  CreateAgentSessionOptions,
  ExtensionToolContext,
  SessionMessageEntry,
} from '@earendil-works/pi-coding-agent';
import { assistant } from '@ontahi/core/runtime/server';
import { expect, it, vi } from 'vitest';

import { questionResult } from './snapshot.js';

import { createPiEngine } from './index.js';

const fixture = vi.hoisted(() => ({
  model: { provider: 'deepseek', id: 'deepseek-flash' },
  entries: [] as SessionMessageEntry[],
  continue: vi.fn(),
  dispose: vi.fn(),
  reload: vi.fn(async () => {}),
  session: vi.fn(),
  prompt: vi.fn(),
  subscribe: vi.fn<(listener: AgentSessionEventListener) => void>(),
}));

vi.mock('@earendil-works/pi-coding-agent', () => {
  const manager = {
    getSessionId: () => 'fixture',
    getBranch: () => fixture.entries,
    appendMessage(message: SessionMessageEntry['message']) {
      fixture.entries.push({
        type: 'message',
        parentId: 'ask',
        id: 'answer',
        timestamp: '2026-12-10',
        message,
      });
    },
  };
  return {
    ModelRuntime: { create: () => ({ getModel: () => fixture.model }) },
    SessionManager: { create: () => manager, open: () => manager },
    SettingsManager: { inMemory: () => ({}) },
    DefaultResourceLoader: class {
      reload = fixture.reload;
    },
    createAgentSession: fixture.session.mockImplementation(async () => ({
      session: {
        model: fixture.model,
        subscribe: fixture.subscribe,
        prompt: fixture.prompt,
        getContextUsage: () => ({ tokens: 1234, contextWindow: 100_000 }),
        dispose: fixture.dispose,
        agent: { continue: fixture.continue },
      },
    })),
  };
});

const asking = (name: string): AssistantMessage => ({
  role: 'assistant',
  api: 'openai-completions',
  provider: 'deepseek',
  model: 'deepseek-flash',
  timestamp: 2,
  stopReason: 'toolUse',
  content: [
    {
      type: 'toolCall',
      id: 'call',
      name,
      arguments: { question: 'What name?' },
    },
  ],
  usage: {
    input: 12,
    output: 7,
    cacheRead: 1,
    cacheWrite: 0,
    totalTokens: 20,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
});

it.each([false, true])('continues the same Pi session with a saved answer: %s', async saved => {
  vi.clearAllMocks();
  const root = await mkdtemp(join(tmpdir(), 'ontahi-pi-'));
  const question = assistant.question();
  try {
    const assistantMessage = asking(question.tool.name);
    fixture.entries = [
      {
        type: 'message',
        parentId: null,
        id: 'user',
        timestamp: '2026-12-10',
        message: { role: 'user', content: 'Make a class.', timestamp: 1 },
      },
      {
        type: 'message',
        parentId: 'user',
        id: 'ask',
        timestamp: '2026-12-10',
        message: assistantMessage,
      },
    ];
    if (saved)
      fixture.entries.push({
        type: 'message',
        parentId: 'ask',
        id: 'answer',
        timestamp: '2026-12-10',
        message: questionResult(question.tool.name, 'call', 'Pepita'),
      });
    fixture.continue.mockImplementation(async () => {
      fixture.entries.push({
        type: 'message',
        parentId: 'answer',
        id: 'final',
        timestamp: '2026-12-10',
        message: {
          ...assistantMessage,
          content: [{ type: 'text', text: 'Done.' }],
          stopReason: 'stop',
        },
      });
    });
    await writeFile(join(root, 'session_fixture.jsonl'), '');
    const engine = await createPiEngine({
      directory: root,
      stateDirectory: root,
      model: fixture.model,
      instructions: 'Fixture',
    });
    expect(await engine.readUsage()).toBeNull();
    await expect(engine.snapshot('missing')).rejects.toThrow('session history');
    const pending = await engine.snapshot('fixture');
    expect(pending.turnId).toBe('user');
    expect(pending.pendingQuestionId).toBe('call');
    expect(pending.question?.id).toBe(saved ? undefined : 'call');
    if (saved)
      await expect(engine.answer('fixture', 'call', 'Other')).rejects.toThrow('does not match');
    await expect(engine.send('fixture', 'Skip question')).rejects.toThrow('already active');
    const [options] = fixture.session.mock.calls[0] as [CreateAgentSessionOptions];
    expect(options.tools).toContain('edit');
    expect(options.tools).not.toContain('bash');
    const updates = vi.fn();
    const control = new AbortController();
    await engine.observeTurn('fixture', control.signal, updates);
    await engine.answer('fixture', 'call', 'Pepita');
    await vi.waitFor(async () => expect((await engine.snapshot('fixture')).finished).toBe(true));
    control.abort();
    await expect(engine.answer('fixture', 'call', 'Other')).rejects.toThrow('no longer pending');
    const settled = await engine.snapshot('fixture');
    expect(settled.turnId).toBe('user');
    expect(settled.messages.map(message => message.text)).toEqual([
      'Make a class.',
      'What name?',
      'Pepita',
      'Done.',
    ]);
    expect(fixture.entries.filter(entry => entry.message.role === 'toolResult')).toHaveLength(1);
    expect(fixture.continue).toHaveBeenCalledOnce();
    expect(fixture.dispose).toHaveBeenCalledOnce();
    expect(updates).toHaveBeenCalledWith('snapshot');
    expect(await engine.readUsage('fixture')).toEqual({
      provider: 'deepseek',
      model: 'deepseek-flash',
      context: { usedTokens: 1234, limitTokens: 100_000 },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('streams separate model messages and accepts a live open question', async () => {
  vi.clearAllMocks();
  fixture.entries = [];
  const root = await mkdtemp(join(tmpdir(), 'ontahi-pi-live-'));
  const question = assistant.question();
  const asked = asking(question.tool.name);
  const controller = new AbortController();
  try {
    const engine = await createPiEngine({
      directory: root,
      stateDirectory: root,
      model: fixture.model,
      instructions: 'Fixture',
    });
    const { id } = await engine.create();
    const [options] = fixture.session.mock.calls[0] as [CreateAgentSessionOptions];
    const event = fixture.subscribe.mock.calls[0][0];
    const tool = options.customTools?.[0];
    if (!tool) throw new Error('Expected a question tool.');
    const append = (id: string, message: SessionMessageEntry['message']) =>
      fixture.entries.push({
        type: 'message',
        parentId: null,
        id,
        timestamp: '2026-12-10',
        message,
      });
    const delta = (text: string) =>
      event({
        type: 'message_update',
        message: asked,
        assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text, partial: asked },
      });
    const updates = vi.fn();
    const parts = await engine.observeTurn(id, controller.signal, updates);
    fixture.prompt.mockImplementation(async () => {
      append('user', { role: 'user', content: 'Make a class.', timestamp: 1 });
      delta('I will ask.');
      append('ask', {
        ...asked,
        content: [{ type: 'text', text: 'I will ask.' }, ...asked.content],
      });
      const response = await tool.execute(
        'call',
        { question: 'What name?' },
        controller.signal,
        undefined,
        {} as ExtensionToolContext,
      );
      append('answer', {
        ...questionResult(question.tool.name, 'call', 'Pepita'),
        content: response.content,
      });
      delta('Done.');
      expect([...parts.keys()]).toEqual(['user:assistant:0', 'user:assistant:1']);
      append('final', { ...asked, stopReason: 'stop', content: [{ type: 'text', text: 'Done.' }] });
    });
    await engine.send(id, 'Make a class.');
    const pending = await engine.snapshot(id);
    expect(pending.question?.id).toBe('call');
    expect(pending.messages.at(-1)?.text).toBe('I will ask.');
    expect(parts.get('user:assistant:0')?.text).toBe('I will ask.');
    await engine.answer(id, 'call', 'Pepita');
    await vi.waitFor(async () => {
      const actual = await engine.snapshot(id);
      expect(actual.finished).toBe(true);
      expect(actual.messages.map(message => message.text)).toEqual([
        'Make a class.',
        'I will ask.',
        'What name?',
        'Pepita',
        'Done.',
      ]);
    });
    expect(parts.size).toBe(0);
    expect(updates).toHaveBeenCalledWith('text');
    expect(fixture.continue).not.toHaveBeenCalled();
  } finally {
    controller.abort();
    await rm(root, { recursive: true, force: true });
  }
});
