import { runtimeProtocolError, type RuntimeTransport } from '@ontahi/core/runtime/protocol';

import { connectDedicatedWorker } from './dedicated-worker.js';
import { connectMessagePort, serveMessagePort } from './message-port.js';

const ownerMessage = 'ontahi.runtime-owner';

export const connectSharedWorkerRuntime = (
  port: MessagePort,
  options: {
    readonly lockName: string;
    readonly createWorker: () => Worker;
    readonly onError?: (error: unknown) => void;
  },
) => {
  const client = connectMessagePort(port);
  const lifetime = new AbortController();
  const stopped = new Promise<void>(resolve => {
    lifetime.signal.addEventListener('abort', () => resolve(), { once: true });
  });
  void navigator.locks
    .request(options.lockName, { signal: lifetime.signal }, async () => {
      const connection = connectDedicatedWorker(options.createWorker());
      const { port1, port2 } = new MessageChannel();
      const stop = serveMessagePort(port1, async request =>
        (await connection).transport.request(request),
      );
      try {
        port.postMessage({ kind: ownerMessage }, [port2]);
        await connection;
        await stopped;
      } finally {
        stop();
        port2.close();
        const worker = await connection.catch(() => undefined);
        worker?.close();
      }
    })
    .catch(error => {
      if (!lifetime.signal.aborted) options.onError?.(error);
    });

  return {
    transport: client.transport,
    close: () => {
      lifetime.abort();
      client.close();
    },
  };
};

export const createSharedWorkerRuntimeRelay = () => {
  type Owner = ReturnType<typeof connectMessagePort>;
  let owner: Owner | undefined;
  const waiting = new Set<(client?: Owner) => void>();
  const waitForOwner = () =>
    new Promise<Owner | undefined>(resolve => {
      const settle = (client?: Owner) => {
        clearTimeout(timeout);
        waiting.delete(settle);
        resolve(client);
      };
      const timeout = setTimeout(settle, 10_000);
      waiting.add(settle);
    });

  const attach = (tab: MessagePort) => {
    tab.addEventListener('message', ({ origin, source, data, ports }) => {
      // The browser supplies the tab's port through the SharedWorker connect event.
      if (origin !== '' || source !== null || data?.kind !== ownerMessage || ports.length !== 1)
        return;
      const [port] = ports;
      owner?.close();
      const client = connectMessagePort(port);
      owner = client;
      for (const settle of waiting) settle(client);
      const release = () => {
        if (owner !== client) return;
        owner = undefined;
      };
      port.addEventListener('close', release, { once: true });
      port.addEventListener('message', ({ data }) => {
        if (data?.kind === 'disconnect') release();
      });
    });
  };

  const dispatch: RuntimeTransport['request'] = async (request, options) => {
    const client = owner ?? (await waitForOwner());
    try {
      if (client) return await client.transport.request(request, options);
    } catch {
      // The old worker may already have committed, so do not replay the request.
    }
    return runtimeProtocolError('dispatch_unavailable', 'The shared runtime did not respond.', {
      id: request.id,
      family: request.family,
    });
  };

  return { attach, dispatch };
};
