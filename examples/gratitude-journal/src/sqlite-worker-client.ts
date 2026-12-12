export const openSqliteJournalWorker = async () => {
  const worker = new Worker(new URL('./journal.sqlite-worker.ts', import.meta.url), {
    type: 'module',
  });
  const { port1, port2 } = new MessageChannel();
  const lifetime = new AbortController();
  try {
    await new Promise<void>((resolve, reject) => {
      worker.addEventListener(
        'message',
        ({ data }) => {
          if (data?.kind === 'ready') resolve();
          else reject(new Error(data?.message ?? 'Could not open SQLite OPFS.'));
        },
        { once: true, signal: lifetime.signal },
      );
      worker.addEventListener('error', event => reject(new Error(event.message)), {
        once: true,
        signal: lifetime.signal,
      });
      const timeout = globalThis.setTimeout(
        () => reject(new Error('Opening SQLite OPFS timed out.')),
        15_000,
      );
      lifetime.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
      worker.postMessage({ kind: 'connect' }, [port1]);
    });
    return { port: port2, close: () => worker.terminate() };
  } catch (error) {
    port2.close();
    worker.terminate();
    throw error;
  } finally {
    lifetime.abort();
  }
};
