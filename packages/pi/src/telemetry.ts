import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import {
  markRuntimeFailure,
  markRuntimeSuccess,
  withRuntimeSpan,
} from '@ontahi/core/runtime/server';

export function tracePiModelRuntime(runtime: ModelRuntime): ModelRuntime {
  const streamSimple: ModelRuntime['streamSimple'] = (model, context, options) => {
    const output = createAssistantMessageEventStream();
    void withRuntimeSpan(
      'ontahi.runtime.model.chat',
      { attributes: { 'ontahi.model.engine': 'pi' } },
      async span => {
        try {
          const stream = runtime.streamSimple(model, context, options);
          for await (const event of stream) output.push(event);
          const result = await stream.result();
          if (
            result.stopReason === 'error' ||
            result.stopReason === 'aborted' ||
            result.stopReason === 'length'
          ) {
            markRuntimeFailure(span, 'model_chat_failed');
          } else {
            markRuntimeSuccess(span);
          }
          output.end(result);
        } catch (error) {
          markRuntimeFailure(span, 'model_chat_failed');
          throw error;
        }
      },
    ).catch((error: unknown) => {
      output.push({
        type: 'error',
        reason: 'error',
        error: {
          role: 'assistant',
          content: [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          timestamp: Date.now(),
          stopReason: 'error',
          errorMessage: error instanceof Error ? error.message : String(error),
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        },
      });
    });
    return output;
  };

  return new Proxy(runtime, {
    get(target, key) {
      if (key === 'streamSimple') return streamSimple;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
