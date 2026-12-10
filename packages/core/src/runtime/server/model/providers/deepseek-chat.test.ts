import { expect, it, vi } from 'vitest';

import { createDeepSeekModelProvider } from './deepseek.js';

function provider(chunks: string[]) {
  return createDeepSeekModelProvider({
    model: 'deepseek-flash',
    apiKey: 'test',
    fetchRequest: vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
              controller.close();
            },
          }),
        ),
    ),
  });
}
const event = (delta: object, finish_reason?: string, usage?: object) =>
  'data: ' + JSON.stringify({ choices: [{ delta, finish_reason }], usage }) + '\n\n';

const input = () => ({
  instructions: 'Fixture',
  messages: [{ role: 'user' as const, text: 'Read.' }],
  tools: [],
  signal: new AbortController().signal,
  onText: vi.fn(),
});

it('streams incremental text and joins fragmented tool calls with final usage', async () => {
  const request = input();
  const first = event({
    content: 'Voy ',
    tool_calls: [{ index: 0, id: 'call1', function: { name: 'read', arguments: '{"path":' } }],
  });
  const response = await provider([
    first.slice(0, 23),
    first.slice(23),
    event({ content: 'a leer.', tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] }),
    event({}, 'tool_calls', { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }),
    'data: [DONE]\n\n',
  ]).streamChat(request);
  expect(request.onText.mock.calls).toEqual([['Voy '], ['a leer.']]);
  expect(response.message).toEqual({
    role: 'assistant',
    text: 'Voy a leer.',
    calls: [{ id: 'call1', name: 'read', arguments: '{"path":"x"}' }],
  });
  expect(response.usage).toMatchObject({ inputTokens: 12, outputTokens: 8, totalTokens: 20 });
});

it('rejects a truncated tool stream', async () => {
  await expect(
    provider([
      event({
        tool_calls: [{ index: 0, id: 'call1', function: { name: 'write', arguments: '{' } }],
      }),
    ]).streamChat(input()),
  ).rejects.toThrow('did not complete');
});
