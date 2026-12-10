import { isRecord } from '../../../../value/object.js';
import type { AssistantChatModel, ModelChatMessage, ModelToolCall } from '../chat.js';

import type { DeepSeekModelProviderOptions } from './deepseek.js';
import { cloudModelUsage } from './usage.js';

function encodeMessage(message: ModelChatMessage) {
  if (message.role === 'tool')
    return { role: 'tool', content: message.text, tool_call_id: message.callId };
  if (message.role === 'user') return { role: 'user', content: message.text };
  return {
    role: 'assistant',
    content: message.text || null,
    ...(message.calls.length && {
      tool_calls: message.calls.map(call => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments },
      })),
    }),
  };
}

export function deepSeekChat({
  apiKey,
  model,
  baseUrl,
  timeoutMs,
  maxOutputTokens,
  fetchRequest,
}: Required<
  Pick<DeepSeekModelProviderOptions, 'apiKey' | 'model' | 'baseUrl' | 'timeoutMs' | 'fetchRequest'>
> &
  Pick<DeepSeekModelProviderOptions, 'maxOutputTokens'>): AssistantChatModel['streamChat'] {
  return async ({ instructions, messages, tools, signal, onText }) => {
    if (!apiKey.trim()) throw new Error('DeepSeek is configured without DEEPSEEK_API_KEY.');
    const started = performance.now();
    const response = await fetchRequest(
      new URL('chat/completions', baseUrl.endsWith('/') ? baseUrl : baseUrl + '/'),
      {
        method: 'POST',
        headers: { authorization: 'Bearer ' + apiKey, 'content-type': 'application/json' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: instructions }, ...messages.map(encodeMessage)],
          thinking: { type: 'disabled' },
          temperature: 0,
          max_tokens: maxOutputTokens ?? 4096,
          stream: true,
          stream_options: { include_usage: true },
          ...(tools.length && {
            tool_choice: 'auto',
            tools: tools.map(({ name, description, inputSchema }) => ({
              type: 'function',
              function: { name, description, parameters: inputSchema },
            })),
          }),
        }),
      },
    );
    if (!response.ok || !response.body) throw new Error('DeepSeek HTTP ' + response.status);

    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const calls = new Map<number, ModelToolCall>();
    let buffer = '';
    let text = '';
    let usage: unknown;
    let finish: unknown;
    let completed = false;
    try {
      while (!completed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const raw of lines) {
          const line = raw.trim();
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') {
            completed = true;
            break;
          }
          const event: unknown = JSON.parse(data);
          if (!isRecord(event) || event.error) throw new Error('Invalid DeepSeek stream event.');
          usage = event.usage ?? usage;
          const choice: unknown = Array.isArray(event.choices) ? event.choices[0] : undefined;
          if (!isRecord(choice)) continue;
          finish = choice.finish_reason ?? finish;
          const delta = choice.delta;
          if (!isRecord(delta)) continue;
          if (typeof delta.content === 'string' && delta.content) {
            text += delta.content;
            onText(delta.content);
          }
          if (!Array.isArray(delta.tool_calls)) continue;
          for (const part of delta.tool_calls as unknown[]) {
            if (
              !isRecord(part) ||
              typeof part.index !== 'number' ||
              !Number.isSafeInteger(part.index) ||
              part.index < 0
            )
              throw new Error('Invalid DeepSeek tool call index.');
            const call = calls.get(part.index) ?? { id: '', name: '', arguments: '' };
            if (typeof part.id === 'string') call.id += part.id;
            if (isRecord(part.function)) {
              if (typeof part.function.name === 'string') call.name += part.function.name;
              if (typeof part.function.arguments === 'string')
                call.arguments += part.function.arguments;
            }
            calls.set(part.index, call);
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }

    const ordered = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
    if (
      !completed ||
      (finish !== 'stop' && finish !== 'tool_calls') ||
      (finish === 'tool_calls') !== Boolean(ordered.length) ||
      ordered.some(call => !call.id || !call.name || !call.arguments) ||
      new Set(ordered.map(call => call.id)).size !== ordered.length
    ) {
      throw new Error('DeepSeek did not complete the response.');
    }
    return {
      message: { role: 'assistant', text, calls: ordered },
      ...(usage === undefined
        ? {}
        : {
            usage: cloudModelUsage({
              provider: 'deepseek',
              model,
              usage,
              durationMs: performance.now() - started,
            }),
          }),
    };
  };
}
