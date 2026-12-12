import type { RuntimeTransport } from '@ontahi/core/runtime/protocol';

import { connectMessagePort, serveMessagePort } from './message-port.js';

type WorkerClient = Pick<Worker, 'addEventListener' | 'postMessage' | 'terminate'>;
type WorkerHost = {
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent) => void,
    options: { once: true },
  ): void;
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
        ({ data }) => {
          if (data?.kind === 'ready') resolve();
          else reject(new Error(data?.message ?? 'Could not start browser runtime worker.'));
        },
        { once: true, signal: lifetime.signal },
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
  scope.addEventListener(
    'message',
    async ({ ports: [port] }) => {
      if (!port) return;
      try {
        serveMessagePort(port, await createDispatch());
        scope.postMessage({ kind: 'ready' });
      } catch (error) {
        port.close();
        scope.postMessage({
          kind: 'error',
          message:
            error instanceof Error ? error.message : 'Could not start browser runtime worker.',
        });
      }
    },
    { once: true },
  );
};
