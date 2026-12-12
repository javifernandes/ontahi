import {
  createRuntimeProtocolRequest,
  createRuntimeProtocolResponse,
} from '@ontahi/core/runtime/protocol';
import { expect, it, vi } from 'vitest';

import { serveMessagePort } from './message-port.js';
import { createSharedWorkerRuntimeRelay } from './shared-worker.js';

const request = createRuntimeProtocolRequest({ id: 'read', family: 'graph.read', body: null });

it('forwards to the replacement owner without replaying an interrupted request', async () => {
  const relay = createSharedWorkerRuntimeRelay();
  const tabs = new MessageChannel();
  relay.attach(tabs.port1);
  tabs.port1.start();
  const mount = (reply: string) => {
    const { port1, port2 } = new MessageChannel();
    const dispatch = vi.fn(async (input: typeof request) => {
      if (reply === 'first') return new Promise<never>(() => undefined);
      return createRuntimeProtocolResponse(input, reply);
    });
    const close = serveMessagePort(port1, dispatch);
    tabs.port2.postMessage({ kind: 'ontahi.runtime-owner' }, [port2]);
    return { close, dispatch };
  };
  const first = mount('first');
  try {
    const interrupted = relay.dispatch(request);
    await vi.waitFor(() => expect(first.dispatch).toHaveBeenCalledOnce());
    first.close();
    await expect(interrupted).resolves.toMatchObject({
      error: { code: 'dispatch_unavailable' },
    });

    const replacement = mount('replacement');
    try {
      await expect(relay.dispatch(request)).resolves.toMatchObject({ body: 'replacement' });
      expect(replacement.dispatch).toHaveBeenCalledOnce();
    } finally {
      replacement.close();
    }
  } finally {
    first.close();
    tabs.port1.close();
    tabs.port2.close();
  }
});
