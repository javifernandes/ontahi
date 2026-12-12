import { connectDedicatedWorker, serveMessagePort } from '@ontahi/runtime-browser';

import { sqliteSharedWorkerName } from './activity.js';

export const shareSqliteOwner = (shared: MessagePort) => {
  const lifetime = new AbortController();
  const stopped = new Promise<void>(resolve => {
    lifetime.signal.addEventListener('abort', () => resolve(), { once: true });
  });
  void navigator.locks
    .request(sqliteSharedWorkerName, { signal: lifetime.signal }, async () => {
      const worker = new Worker(new URL('./workers/sqlite.ts', import.meta.url), {
        type: 'module',
      });
      // The lock follows the tab. Once granted, this tab supplies the SharedWorker's SQLite port.
      const { port1, port2 } = new MessageChannel();
      const connection = connectDedicatedWorker(worker);
      const stop = serveMessagePort(port1, async request => {
        const client = await connection;
        return client.transport.request(request);
      });
      shared.postMessage({ kind: 'journal-sqlite-owner' }, [port2]);
      try {
        await connection;
        await stopped;
      } finally {
        stop();
        const client = await connection.catch(() => undefined);
        client?.close();
      }
    })
    .catch(error => {
      if (!lifetime.signal.aborted) console.error('No se pudo abrir SQLite compartido.', error);
    });
  return () => lifetime.abort();
};
