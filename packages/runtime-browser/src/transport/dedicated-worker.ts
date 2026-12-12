import type { RuntimeTransport } from '@ontahi/core/runtime/protocol';

import { connectMessagePort, serveMessagePort } from './message-port.js';

type WorkerClient = Pick<Worker, 'addEventListener' | 'postMessage' | 'terminate'>;
type WorkerHost = {
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  postMessage(message: unknown): void;
};

export const connectDedicatedWorker = async (
  worker: WorkerClient,
  { startupTimeoutMs = 15_000 } = {},
) => {
  const { port1, port2 } = new MessageChannel();
  const lifetime = new AbortController();
  try {
    await new Promise<void>((resolve, reject) => {
      worker.addEventListener(
        'message',
        event => {
          // Worker messages arrive on an implicit MessagePort with no document origin.
          if (event.origin !== '' || event.source !== null) return;
          const { data } = event;
          if (data?.kind === 'ready') resolve();
          if (data?.kind === 'error' && typeof data.message === 'string')
            reject(new Error(data.message));
        },
        { signal: lifetime.signal },
      );
      worker.addEventListener('error', event => reject(new Error(event.message)), {
        once: true,
        signal: lifetime.signal,
      });
      const timeout = globalThis.setTimeout(
        () => reject(new Error('Starting browser runtime worker timed out.')),
        startupTimeoutMs,
      );
      lifetime.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
      worker.postMessage({ kind: 'connect' }, [port1]);
    });
    const client = connectMessagePort(port2);
    return {
      transport: client.transport,
      close: () => {
        try {
          client.close();
        } finally {
          worker.terminate();
        }
      },
    };
  } catch (error) {
    port1.close();
    port2.close();
    worker.terminate();
    throw error;
  } finally {
    lifetime.abort();
  }
};

export const serveDedicatedWorker = (
  scope: WorkerHost,
  createDispatch: () => Promise<RuntimeTransport['request']>,
) => {
  const connect = async (event: MessageEvent) => {
    // The creator's implicit MessagePort has no cross-document sender.
    if (event.origin !== '' || event.source !== null) return;
    const [port] = event.ports;
    if (event.data?.kind !== 'connect' || !port || event.ports.length !== 1) return;
    scope.removeEventListener('message', connect);
    try {
      serveMessagePort(port, await createDispatch());
      scope.postMessage({ kind: 'ready' });
    } catch (error) {
      port.close();
      scope.postMessage({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not start browser runtime worker.',
      });
    }
  };
  scope.addEventListener('message', connect);
};
