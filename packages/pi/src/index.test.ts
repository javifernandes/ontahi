import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AssistantMessage } from '@earendil-works/pi-ai';
import type {
  CreateAgentSessionOptions,
  SessionMessageEntry,
} from '@earendil-works/pi-coding-agent';
import { assistant } from '@ontahi/core/runtime/server';
import { expect, it, vi } from 'vitest';

import { createPiEngine } from './index.js';

const fixture = vi.hoisted(() => ({
  model: { provider: 'deepseek', id: 'deepseek-flash' },
  entries: [] as SessionMessageEntry[],
  continue: vi.fn(),
  dispose: vi.fn(),
  reload: vi.fn(async () => {}),
  session: vi.fn(),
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
        subscribe: vi.fn(),
        getContextUsage: () => ({ tokens: 1234, contextWindow: 100_000 }),
        dispose: fixture.dispose,
        agent: { continue: fixture.continue },
      },
    })),
  };
});

it('recovers a saved question, records its answer once, and continues the same Pi session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ontahi-pi-'));
  const question = assistant.question();
  try {
    const assistantMessage: AssistantMessage = {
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
          name: question.tool.name,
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
    };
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
    expect(pending.question?.id).toBe('call');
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
