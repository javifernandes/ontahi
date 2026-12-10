import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { assistant } from '@ontahi/core/runtime/server';
import { expect, it, vi } from 'vitest';

import { createLangGraphAssistantEngine } from './assistant-engine.js';
import type { LangGraphAssistantEngineOptions } from './assistant-graph.js';

it('reopens a pending question and executes the resulting tool once on the same turn', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'langgraph-assistant-'));
  const filename = join(directory, 'engine.sqlite');
  const write = vi.fn();
  const question = assistant.question();
  const first = SqliteSaver.fromConnString(filename);
  const second = SqliteSaver.fromConnString(filename);
  try {
    const options: LangGraphAssistantEngineOptions = {
      instructions: 'Fixture.',
      checkpointer: first,
      tools: [
        {
          name: 'write',
          description: 'Write fixture',
          inputSchema: {
            type: 'object',
            properties: { name: { type: 'string' } },
            required: ['name'],
          },
          run: write,
        },
      ],
      model: {
        async streamChat({ messages, onText }) {
          const last = messages.at(-1);
          const calls =
            last?.role === 'user'
              ? [
                  {
                    id: 'question',
                    name: question.tool.name,
                    arguments: '{"question":"¿Cómo se llama?"}',
                  },
                ]
              : last?.role === 'tool' && last.callId === 'question'
                ? [{ id: 'write', name: 'write', arguments: '{"name":"Pepita"}' }]
                : [];
          if (!calls.length) onText('Listo');
          return { message: { role: 'assistant', text: calls.length ? '' : 'Listo', calls } };
        },
      },
    };
    const engine = createLangGraphAssistantEngine(options);
    await engine.send('session', 'Creá una clase.');
    const pending = await vi.waitFor(async () => {
      const state = await engine.snapshot('session');
      expect(state.question?.id).toBe('question');
      return state;
    });
    first.db.close();
    expect(write).not.toHaveBeenCalled();
    const resumed = createLangGraphAssistantEngine({ ...options, checkpointer: second });
    expect((await resumed.snapshot('session')).question).toEqual(pending.question);
    await resumed.answer('session', 'question', 'Pepita');
    await vi.waitFor(async () => {
      const state = await resumed.snapshot('session');
      expect(state.finished).toBe(true);
      expect(state.error).toBe('');
      expect(state.turnId).toBe(pending.turnId);
      expect(state.messages.map(message => message.text)).toEqual([
        'Creá una clase.',
        '¿Cómo se llama?',
        'Pepita',
        'Listo',
      ]);
    });
    await expect(resumed.answer('session', 'question', 'Pepita')).rejects.toThrow(
      'no longer pending',
    );
    expect(write).toHaveBeenCalledOnce();
  } finally {
    if (first.db.open) first.db.close();
    if (second.db.open) second.db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
