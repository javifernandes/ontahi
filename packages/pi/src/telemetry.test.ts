import { AsyncLocalStorage } from 'node:async_hooks';

import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { configureServerRuntime, resetServerRuntimeForTests } from '@ontahi/core/runtime/server';
import { expect, it, vi } from 'vitest';

import { tracePiModelRuntime } from './telemetry.js';

it.each(['stop', 'length', 'thrown'] as const)(
  'traces the model stream under its caller for %s',
  async ending => {
    const context = new AsyncLocalStorage<string>();
    const marks: string[] = [];
    const seen: (string | undefined)[] = [];
    configureServerRuntime({
      telemetry: {
        async withSpan(name, _options, execute) {
          seen.push(context.getStore());
          return context.run(name, () => execute(name));
        },
        markSuccess(span) {
          marks.push('success:' + String(span));
        },
        markFailure(span) {
          marks.push('failure:' + String(span));
        },
        getRuntimeAttributes: () => ({}),
      },
    });
    try {
      type SelectedModel = Parameters<ModelRuntime['streamSimple']>[0];
      const selected = {
        api: 'openai-completions',
        provider: 'deepseek',
        id: 'deepseek-flash',
      } as SelectedModel;
      const streamSimple = vi.fn(() => {
        seen.push(context.getStore());
        if (ending === 'thrown') throw new Error('network failed');
        const stream = createAssistantMessageEventStream();
        const message: AssistantMessage = {
          role: 'assistant',
          api: selected.api,
          provider: selected.provider,
          model: selected.id,
          timestamp: Date.now(),
          stopReason: ending,
          content: [{ type: 'text', text: 'Hi' }],
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        };
        stream.end(message);
        return stream;
      });
      const runtime = tracePiModelRuntime({ streamSimple } as unknown as ModelRuntime);
      const result = await context.run('assistant-turn', () =>
        runtime.streamSimple(selected, { messages: [] }).result(),
      );
      expect(result.stopReason).toBe(ending === 'thrown' ? 'error' : ending);
      expect(seen).toEqual(['assistant-turn', 'ontahi.runtime.model.chat']);
      expect(marks).toEqual([
        (ending === 'stop' ? 'success' : 'failure') + ':ontahi.runtime.model.chat',
      ]);
    } finally {
      resetServerRuntimeForTests();
    }
  },
);
