import assert from 'node:assert/strict';
import { createOpenCodeEngine } from '@ontahi/opencode';

for (const fail of [false, true]) {
  let controller;
  const updates = [];
  const engine = createOpenCodeEngine({
    origin: 'http://127.0.0.1:49172',
    directory: new URL('.', import.meta.url).pathname,
    agentName: 'fixture',
    model: { providerID: 'fixture', modelID: 'model' },
    request: async () =>
      new Response(
        new ReadableStream({
          start(stream) {
            controller = stream;
          },
        }),
      ),
  });
  const parts = await engine.observeTurn('fixture', new AbortController().signal, update => {
    updates.push(update);
  });
  const emit = (type, properties) =>
    controller.enqueue(
      new TextEncoder().encode(
        `data: ${JSON.stringify({ type, properties: { sessionID: 'fixture', ...properties } })}\n\n`,
      ),
    );
  emit('message.part.updated', { part: { id: 'p', type: 'text', text: 'H' } });
  emit('message.part.delta', { field: 'text', partID: 'p', delta: 'i' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(parts.get('p'), { text: 'Hi', streamed: true });
  if (fail) controller.error(new Error('Closed unexpectedly'));
  else controller.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(parts.size, 0);
  assert.deepEqual(updates, ['text', 'text', 'snapshot']);
}
