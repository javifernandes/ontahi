// Storage experiment for 142.4. The worker speaks only to the browser test fixture.
import { summarizeCheckpoint } from './durable-summary-step.ts';
const requestResult = request =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const open = () => {
  const request = indexedDB.open('durable-journal-recovery-proof', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('tasks');
    request.result.createObjectStore('summaries', { autoIncrement: true });
  };
  return requestResult(request);
};

const execute = async ({ action, runId, token }) => {
  const database = await open();
  try {
    let entryCount;
    if (action === 'complete' || action === 'abort-completion') {
      const current = await requestResult(
        database.transaction('tasks').objectStore('tasks').get(runId),
      );
      if (current?.status !== 'running' || current.token !== token) return false;
      entryCount = await summarizeCheckpoint(current.checkpoint, runId);
    }

    const transaction = database.transaction(['tasks', 'summaries'], 'readwrite');
    const committed = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error ?? new Error('Aborted'));
    });
    const tasks = transaction.objectStore('tasks');
    const summaries = transaction.objectStore('summaries');
    const current = await requestResult(tasks.get(runId));
    let result;
    switch (action) {
      case 'checkpoint':
        tasks.add(
          {
            runId,
            token,
            status: 'running',
            checkpoint: { version: 1, state: { step: 'summarize', processed: 2 } },
          },
          runId,
        );
        break;
      case 'recover':
        if (current?.status === 'running' && current.token === token) {
          result = { ...current, token: token + 1 };
          tasks.put(result, runId);
        }
        break;
      case 'complete':
      case 'abort-completion':
        if (current?.status === 'running' && current.token === token) {
          tasks.put({ ...current, status: 'completed' }, runId);
          summaries.add({ runId, entryCount });
          if (action === 'abort-completion') {
            await requestResult(summaries.count());
            transaction.abort();
            await committed.catch(error => {
              if (error.message !== 'Aborted') throw error;
            });
            return false;
          }
          result = true;
        } else {
          result = false;
        }
        break;
      case 'inspect':
        result = { run: current, summaries: await requestResult(summaries.getAll()) };
        break;
      default:
        throw new Error('Unknown test action');
    }
    await committed;
    return result;
  } finally {
    database.close();
  }
};

self.onconnect = ({ ports: [port] }) => {
  port.onmessage = async ({ data }) => {
    try {
      port.postMessage({ result: await execute(data) });
    } catch (error) {
      port.postMessage({ error: String(error) });
    }
  };
};
