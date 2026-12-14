import {
  createBrowserCheckpointExecutor,
  createIndexedDbTaskStorage,
} from '@ontahi/runtime-browser';
import { Chunk, Deferred, Effect, Stream } from 'effect';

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

const taskStorage = createIndexedDbTaskStorage({ namespace: 'durable-task-storage-proof' });
const proveCancellation = async runId => {
  const started = await Effect.runPromise(Deferred.make());
  const finished = await Effect.runPromise(Deferred.make());
  let interrupted = false;
  let published = false;
  const task = {
    id: 'Journal.cancellable',
    run: () => Effect.dieMessage('Expected checkpoint execution'),
    execution: {
      initial: () => ({ step: 'wait' }),
      steps: {
        wait: {
          run: () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.zipRight(Effect.never),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  interrupted = true;
                }),
              ),
            ),
        },
      },
    },
  };
  const executor = createBrowserCheckpointExecutor({
    task,
    storage: taskStorage,
    readInput: () => undefined,
    publish: async () => {
      published = true;
    },
    onChange: () => {
      if (executor.running === 0) Effect.runSync(Deferred.succeed(finished, undefined));
    },
  });
  const ref = { taskId: task.id, runId };
  await Effect.runPromise(
    taskStorage.create({
      ...ref,
      checkpoint: { version: 1, state: { step: 'wait' } },
    }),
  );
  executor.resume(runId);
  await Effect.runPromise(Deferred.await(started));
  const cancelled = await executor.cancel(runId);
  await Effect.runPromise(Deferred.await(finished));
  return {
    cancelled,
    interrupted,
    published,
    status: (await Effect.runPromise(taskStorage.loadSource(ref))).status,
  };
};
const leaseTaskId = 'Journal.leased';
const leaseExecutor = (phase, ready, finished) => {
  const executor = createBrowserCheckpointExecutor({
    task: {
      id: leaseTaskId,
      run: () => Effect.dieMessage('Expected checkpoint execution'),
      execution: {
        initial: () => ({ step: 'run' }),
        steps: {
          run: {
            run: ({ context }) =>
              context
                .progress({ phase })
                .pipe(
                  Effect.zipRight(Deferred.succeed(ready, undefined)),
                  Effect.zipRight(
                    phase === 'original'
                      ? Effect.never
                      : Effect.succeed({ kind: 'complete', result: phase }),
                  ),
                ),
          },
        },
      },
    },
    storage: taskStorage,
    leaseMs: 500,
    readInput: () => undefined,
    publish: async () => {},
    onChange: () => {
      if (executor.running === 0) Effect.runSync(Deferred.succeed(finished, undefined));
    },
  });
  return executor;
};
const executeLease = async ({ action, runId, token: phase }) => {
  const ref = { taskId: leaseTaskId, runId };
  if (action === 'storage-lease-read') return Effect.runPromise(taskStorage.loadSource(ref));
  if (action === 'storage-lease-observe') {
    const snapshots = await Effect.runPromise(
      leaseExecutor()
        .observe(runId)
        .pipe(
          Stream.takeUntil(snapshot => snapshot.status === 'completed'),
          Stream.runCollect,
          Effect.timeout('6 seconds'),
        ),
    );
    return Chunk.toReadonlyArray(snapshots).map(snapshot => [
      snapshot.status,
      snapshot.progress?.phase ?? null,
    ]);
  }
  if (phase === 'original') {
    await Effect.runPromise(
      taskStorage.create({
        ...ref,
        checkpoint: { version: 1, state: { step: 'run' } },
      }),
    );
  }
  const ready = await Effect.runPromise(Deferred.make());
  const finished = await Effect.runPromise(Deferred.make());
  leaseExecutor(phase, ready, finished).resume(runId);
  await Effect.runPromise(
    Deferred.await(phase === 'original' ? ready : finished).pipe(Effect.timeout('6 seconds')),
  );
  return Effect.runPromise(taskStorage.loadSource(ref));
};
const executeStorage = ({ action, runId, token }) => {
  if (action.startsWith('storage-lease-')) return executeLease({ action, runId, token });
  const ref = { taskId: 'Journal.summarize', runId };
  const lease = (token, expiresAt) => ({ name: 'browser', executionLease: { token, expiresAt } });
  const expired = lease('old', '2000-01-01T00:00:00.000Z');
  const current = lease('replacement', '2999-01-01T00:00:00.000Z');

  switch (action) {
    case 'storage-admit':
      return Effect.runPromise(
        taskStorage.admit(
          {
            ...ref,
            input: { date: '2026-12-12' },
            checkpoint: { version: 1, state: { step: 'summarize' } },
          },
          { policy: 'skip-if-completed', key: 'once' },
        ),
      );
    case 'storage-start':
      return Effect.runPromise(
        taskStorage.updateIfStatus(ref, 'queued', { status: 'running', runtime: expired }),
      );
    case 'storage-claim':
      return Effect.runPromise(
        taskStorage.updateIfStatus(
          ref,
          'running',
          { runtime: current },
          {
            runtime: expired,
            leaseState: 'available',
          },
        ),
      );
    case 'storage-finish-stale':
      return Effect.runPromise(
        taskStorage.updateIfStatus(
          ref,
          'running',
          { status: 'completed' },
          {
            runtime: expired,
          },
        ),
      );
    case 'storage-cancel':
      return Effect.runPromise(
        taskStorage.updateIfStatus(
          ref,
          'running',
          {
            status: 'cancelled',
            checkpoint: undefined,
          },
          { runtime: current, leaseState: 'live' },
        ),
      );
    case 'storage-finish-after-cancel':
      return Effect.runPromise(
        taskStorage.updateIfStatus(
          ref,
          'running',
          { status: 'completed' },
          {
            runtime: current,
          },
        ),
      );
    case 'storage-executor-cancel':
      return proveCancellation(runId);
    case 'storage-read':
      return Effect.runPromise(taskStorage.loadSource(ref));
    default:
      throw new Error('Unknown storage test action');
  }
};

self.onconnect = ({ ports: [port] }) => {
  port.onmessage = async ({ data }) => {
    try {
      port.postMessage({
        result: await (data.action.startsWith('storage-') ? executeStorage(data) : execute(data)),
      });
    } catch (error) {
      port.postMessage({ error: String(error) });
    }
  };
};
