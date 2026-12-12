import {
  createRuntimeProtocolRequest,
  createRuntimeProtocolResponse,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import { expect, it, vi } from 'vitest';

import { connectDedicatedWorker, serveDedicatedWorker } from './dedicated-worker.js';

const request = createRuntimeProtocolRequest({
  id: 'read',
  family: 'graph.read',
  body: null,
});

const workerPair = () => {
  const client = new EventTarget();
  const host = new EventTarget();
  return {
    worker: {
      addEventListener: client.addEventListener.bind(client) as Worker['addEventListener'],
      postMessage: (data: unknown, transfer?: Transferable[] | StructuredSerializeOptions) =>
        host.dispatchEvent(
          new MessageEvent('message', {
            data,
            ports: (Array.isArray(transfer) ? transfer : transfer?.transfer) as MessagePort[],
          }),
        ),
      terminate: vi.fn(),
    },
    scope: {
      addEventListener: host.addEventListener.bind(host) as Worker['addEventListener'],
      postMessage: (data: unknown) => client.dispatchEvent(new MessageEvent('message', { data })),
    },
  };
};

it('connects a ready worker and delegates requests through its MessagePort', async () => {
  const { worker, scope } = workerPair();
  const dispatch: RuntimeTransport['request'] = async input =>
    createRuntimeProtocolResponse(input, { value: 'worker reply' });
  serveDedicatedWorker(scope, async () => dispatch);
  const client = await connectDedicatedWorker(worker);
  try {
    await expect(client.transport.request(request)).resolves.toMatchObject({
      body: { value: 'worker reply' },
    });
  } finally {
    client.close();
  }
  expect(worker.terminate).toHaveBeenCalledOnce();
  await expect(client.transport.request(request)).rejects.toThrow('disconnected');
});

it('returns the startup error and terminates a worker that cannot open its storage', async () => {
  const { worker, scope } = workerPair();
  serveDedicatedWorker(scope, async () => {
    throw new Error('Storage is unavailable');
  });
  await expect(connectDedicatedWorker(worker)).rejects.toThrow('Storage is unavailable');
  expect(worker.terminate).toHaveBeenCalledOnce();
});
