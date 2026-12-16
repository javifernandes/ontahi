import {
  createRuntimeProtocolRequest,
  createRuntimeProtocolResponse,
} from '@ontahi/core/runtime/protocol';
import { expect, it } from 'vitest';

import { connectMessagePort, serveMessagePort } from './message-port.js';

const request = createRuntimeProtocolRequest({
  id: 'call',
  family: 'operation',
  body: { version: 1, kind: 'invoke', operationId: 'JournalEntry.writeEntry' },
});

it('matches reversed replies and ignores a duplicate', async () => {
  const { port1, port2 } = new MessageChannel();
  const client = connectMessagePort(port1);
  const queued: (() => void)[] = [];
  port2.onmessage = ({ data }) => {
    const reply = () =>
      port2.postMessage({
        kind: 'reply',
        exchange: data.exchange,
        response: createRuntimeProtocolResponse(data.request, data.request.id),
      });
    queued.push(reply);
    if (queued.length === 2) {
      reply();
      reply();
      queued[0]!();
    }
  };
  try {
    const first = client.transport.request(request);
    const second = client.transport.request({ ...request, id: 'second' });
    await expect(Promise.all([first, second])).resolves.toMatchObject([
      { body: 'call' },
      { body: 'second' },
    ]);
  } finally {
    client.close();
    port2.close();
  }
});

it('rejects a malformed correlated reply', async () => {
  const { port1, port2 } = new MessageChannel();
  const client = connectMessagePort(port1);
  port2.onmessage = ({ data }) =>
    port2.postMessage({ kind: 'reply', exchange: data.exchange, response: {} });
  try {
    await expect(client.transport.request(request)).rejects.toThrow(/invalid|mismatched/i);
  } finally {
    client.close();
    port2.close();
  }
});

it('settles pending work on abort and on peer teardown', async () => {
  const { port1, port2 } = new MessageChannel();
  const client = connectMessagePort(port1);
  const stop = serveMessagePort(port2, () => new Promise(() => undefined));
  try {
    const controller = new AbortController();
    const aborted = client.transport.request(request, { signal: controller.signal });
    controller.abort(new Error('caller aborted'));
    await expect(aborted).rejects.toThrow('caller aborted');
    const disconnected = client.transport.request(request);
    stop();
    await expect(disconnected).rejects.toThrow('MessagePort disconnected');
  } finally {
    client.close();
    stop();
  }
});

it('reports peer teardown once', async () => {
  const { port1, port2 } = new MessageChannel();
  const client = connectMessagePort(port1);
  let closed = 0;
  let disconnected: () => void;
  const observed = new Promise<void>(resolve => {
    disconnected = resolve;
  });
  const stop = serveMessagePort(
    port2,
    () => new Promise(() => undefined),
    () => {
      closed += 1;
      disconnected();
    },
  );
  try {
    client.close();
    await observed;
    stop();
    expect(closed).toBe(1);
  } finally {
    stop();
  }
});
