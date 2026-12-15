import { graphSchema } from '@ontahi/core';
import {
  defineEvent,
  reconcileTaskEffect,
  runTaskRetryAttempt,
} from '@ontahi/core/runtime/operation-host';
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
const leaseExecutor = (phase, ready, finished, storage = taskStorage) => {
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
    storage,
    leaseMs: 500,
    readInput: () => undefined,
    publish: async () => {},
    onChange: () => {
      if (executor.running === 0) Effect.runSync(Deferred.succeed(finished, undefined));
    },
  });
  return executor;
};
let contender;
const executeLease = async ({ action, runId, token: phase }) => {
  const ref = { taskId: leaseTaskId, runId };
  if (action === 'storage-lease-probe') {
    const waiting = await Effect.runPromise(Deferred.make());
    const ready = await Effect.runPromise(Deferred.make());
    const finished = await Effect.runPromise(Deferred.make());
    contender = leaseExecutor('blocked', ready, finished, {
      ...taskStorage,
      loadSource: ref =>
        taskStorage
          .loadSource(ref)
          .pipe(
            Effect.tap(run =>
              Date.parse(run.runtime?.executionLease?.expiresAt ?? '') > Date.now()
                ? Deferred.succeed(waiting, undefined)
                : Effect.void,
            ),
          ),
    });
    contender.resume(runId);
    await Effect.runPromise(Deferred.await(waiting).pipe(Effect.timeout('3 seconds')));
    return contender.isActive(runId);
  }
  if (action === 'storage-lease-probe-pending') return contender?.isActive(runId) ?? false;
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
const proveLegacyUpgrade = async () => {
  const namespace = 'durable-task-storage-v1';
  const request = indexedDB.open(namespace, 1);
  request.onupgradeneeded = () => {
    const database = request.result;
    const runs = database.createObjectStore('runs');
    database.createObjectStore('admissions');
    const source = {
      taskId: 'Legacy.task',
      input: null,
      trigger: { cause: 'manual' },
      status: 'waiting',
      updatedAt: new Date().toISOString(),
    };
    runs.add(
      {
        ...source,
        runId: 'invalid',
        checkpoint: {
          version: 1,
          state: { step: 'wait' },
          timer: { dueAtMs: 8640000000000001 },
        },
      },
      [source.taskId, 'invalid'],
    );
    runs.add({ ...source, runId: 'valid', status: 'queued' }, [source.taskId, 'valid']);
  };
  (await requestResult(request)).close();
  const upgraded = createIndexedDbTaskStorage({ namespace });
  const good = { taskId: 'Legacy.task', runId: 'valid' };
  const bad = { ...good, runId: 'invalid' };
  const [baseline, preserved, failedWrite, valid] = await Promise.all([
    Effect.runPromise(Stream.runHead(upgraded.observeSnapshots(good))),
    Effect.runPromise(upgraded.loadSource(bad)),
    Effect.runPromise(
      Effect.exit(
        upgraded.update(good, {
          status: 'waiting',
          checkpoint: { version: 1, state: { step: 'wait' }, timer: { dueAtMs: 8640000000000001 } },
        }),
      ),
    ),
    Effect.runPromise(upgraded.loadSource(good)),
  ]);
  return {
    baseline: baseline.value?.status,
    preserved: preserved.checkpoint.timer.dueAtMs,
    failedWrite: failedWrite._tag,
    valid: valid.status,
    after: (await Effect.runPromise(upgraded.loadSource(good))).status,
  };
};
const SummaryReady = defineEvent({
  id: 'Journal.summaryReady',
  version: 1,
  description: 'A Journal summary is ready to publish.',
  payload: graphSchema.object({ summary: graphSchema.string() }),
});

const executeWait = async ({ action, runId, token }) => {
  const interaction = action.startsWith('storage-interaction-');
  const eventWait = action.startsWith('storage-event-');
  const deadlineWait = action.startsWith('storage-event-deadline-');
  const ref = {
    taskId: eventWait ? 'Journal.event' : interaction ? 'Journal.interaction' : 'Journal.timer',
    runId,
  };
  if (action === 'storage-event-retain') {
    return taskStorage.retainEvent(
      {
        ...SummaryReady.emit({
          summary: token === 'unrelated' ? 'wrong summary' : 'retained summary',
        }),
        correlation: { runId: token === 'unrelated' ? 'another-run' : runId },
      },
      `${runId}:${token}`,
    );
  }
  if (action.endsWith('-read')) return Effect.runPromise(taskStorage.loadSource(ref));
  if (action.endsWith('-history')) {
    const history = await Effect.runPromise(
      taskStorage.observeSnapshots(ref).pipe(
        Stream.takeUntil(snapshot => snapshot.status === 'completed'),
        Stream.runCollect,
        Effect.timeout('8 seconds'),
      ),
    );
    return Chunk.toReadonlyArray(history).map(snapshot => snapshot.status);
  }

  const parking = action.endsWith('-start');
  const done = await Effect.runPromise(Deferred.make());
  let publications = 0;
  const task = {
    id: ref.taskId,
    run: () => Effect.dieMessage('Expected checkpoint execution'),
    execution: {
      initial: () => ({ step: 'park' }),
      steps: {
        park: {
          run: ({ input }) => {
            const state = { step: 'finish' };
            if (eventWait)
              return Effect.succeed({
                kind: 'event',
                event: {
                  declaration: SummaryReady,
                  correlation: { runId },
                  ...(deadlineWait ? { timeoutMs: 4000, onTimeout: 'continue' } : {}),
                },
                state,
              });
            if (interaction)
              return Effect.succeed({
                kind: 'interaction',
                interaction: {
                  id: 'approve-summary',
                  prompt: 'Publish the summary?',
                  proposal: { id: 'summary', summary: 'Publish the summary', requests: [{}] },
                },
                state,
              });
            return Effect.succeed({ kind: 'timer', dueAt: input.dueAt, state });
          },
        },
        finish: {
          run: ({ input, response, event }) =>
            Effect.sync(() => {
              if (eventWait) {
                if (!event && runId.startsWith('deadline-'))
                  return { kind: 'complete', result: 'deadline elapsed' };
                if (event?.payload.summary !== 'retained summary')
                  throw new Error('Matching Event missing');
                return { kind: 'complete', result: event.payload.summary };
              }
              if (interaction) {
                if (response?.decision !== 'approve') throw new Error('Approval response missing');
                return { kind: 'complete', result: 'approved' };
              }
              if (Date.now() < Date.parse(input.dueAt)) throw new Error('Timer fired early');
              return { kind: 'complete', result: 'timer fired' };
            }),
        },
      },
    },
  };
  let transientPollFailure = runId === 'deadline-late' && !parking;
  const pollEventWait = async ref => {
    if (parking && deadlineWait) return false;
    if (transientPollFailure) {
      transientPollFailure = false;
      throw new Error('Transient Event poll failure');
    }
    return taskStorage.pollEventWait(ref);
  };
  const executor = createBrowserCheckpointExecutor({
    task,
    storage: taskStorage,
    ...(eventWait
      ? {
          events: {
            declarations: [SummaryReady],
            pollEventWait,
          },
        }
      : {}),
    authorizeInteraction: (_run, { actor }) => actor.kind === 'system',
    readInput: run => run.input,
    publish: async () => {
      publications += 1;
    },
    onChange: () => {
      if (executor.running === 0) Effect.runSync(Deferred.succeed(done, undefined));
    },
  });
  if (parking)
    await Effect.runPromise(
      taskStorage.create({
        ...ref,
        input: interaction ? {} : { dueAt: token },
        checkpoint: { version: 1, state: task.execution.initial() },
      }),
    );
  const waiting = parking
    ? Effect.runPromise(
        taskStorage.observeSnapshots(ref).pipe(
          Stream.filter(snapshot => snapshot.status === 'waiting'),
          Stream.runHead,
          Effect.timeout('8 seconds'),
        ),
      )
    : undefined;
  let accepted;
  if (interaction && !parking) {
    accepted = await executor.respondToInteraction(
      runId,
      { interactionId: 'approve-summary', decision: 'approve' },
      { actor: { kind: token === 'denied' ? 'anonymous' : 'system' } },
    );
  } else executor.resume(runId);
  if (waiting) await waiting;
  else if (accepted !== false)
    await Effect.runPromise(Deferred.await(done).pipe(Effect.timeout('8 seconds')));
  return { source: await Effect.runPromise(taskStorage.loadSource(ref)), publications, accepted };
};

const executeRetry = async ({ action, runId }) => {
  const ref = { taskId: 'Journal.retry', runId };
  const start = action === 'storage-retry-start';
  const done = await Effect.runPromise(Deferred.make());
  const task = {
    id: ref.taskId,
    run: () => Effect.dieMessage('Expected checkpoint execution'),
    execution: {
      initial: () => ({ step: 'attempt' }),
      steps: {
        attempt: {
          run: ({ state }) => {
            const { retry } = state;
            const provider = Effect.promise(signal =>
              fetch(`/retry-invocations/${encodeURIComponent(runId)}`, { method: 'POST', signal }),
            ).pipe(
              Effect.zipRight(
                Effect.suspend(() => {
                  if (Date.now() >= retry.prepared.retryUntil)
                    return Effect.fail({
                      reason: 'task_effect_outcome_ambiguous',
                      message: 'Provider window expired',
                    });
                  if (retry.attempt === 1 || runId === 'retry-exhausts')
                    return Effect.fail({
                      reason: 'provider_busy',
                      message: 'Retryable provider response',
                    });
                  return Effect.succeed({
                    attempt: retry.attempt,
                    providerKey: retry.prepared.providerKey,
                  });
                }),
              ),
            );
            return runTaskRetryAttempt(retry, provider).pipe(
              Effect.map(outcome =>
                outcome.kind === 'success'
                  ? { kind: 'complete', result: outcome.result }
                  : {
                      kind: 'timer',
                      dueAt: outcome.dueAt,
                      state: { step: 'attempt', retry: outcome.retry },
                    },
              ),
            );
          },
        },
      },
    },
  };
  const executor = createBrowserCheckpointExecutor({
    task,
    storage: taskStorage,
    readInput: () => undefined,
    publish: async () => {},
    onChange: () => {
      if (executor.running === 0) Effect.runSync(Deferred.succeed(done, undefined));
    },
  });
  if (start)
    await Effect.runPromise(
      taskStorage.create({
        ...ref,
        checkpoint: {
          version: 1,
          state: {
            step: 'attempt',
            retry: {
              prepared: { providerKey: `provider:${runId}`, retryUntil: Date.now() + 60000 },
              attempt: 1,
              policy: {
                maxAttempts: 2,
                when: ['provider_busy'],
                backoff: { kind: 'fixed', delayMs: 4000 },
              },
            },
          },
        },
      }),
    );
  const waiting = start
    ? Effect.runPromise(
        taskStorage.observeSnapshots(ref).pipe(
          Stream.filter(snapshot => snapshot.status === 'waiting'),
          Stream.runHead,
          Effect.timeout('8 seconds'),
        ),
      )
    : undefined;
  executor.resume(runId);
  if (waiting) await waiting;
  else await Effect.runPromise(Deferred.await(done).pipe(Effect.timeout('8 seconds')));
  return Effect.runPromise(taskStorage.loadSource(ref));
};

const executeExternal = async ({ action, runId, token }) => {
  const ref = { taskId: 'Journal.external', runId };
  const checkpoint = { version: 1, state: { step: 'publish', externalReference: runId } };
  if (action === 'storage-effect-start' || action === 'storage-effect-seed')
    await Effect.runPromise(taskStorage.create({ ...ref, checkpoint }));
  if (action === 'storage-effect-seed') return;

  const done = await Effect.runPromise(Deferred.make());
  const task = {
    id: ref.taskId,
    run: () => Effect.dieMessage('Expected checkpoint execution'),
    execution: {
      initial: () => checkpoint.state,
      steps: {
        publish: {
          run: ({ state }) =>
            Effect.succeed({
              kind: 'complete',
              result: state.externalReference,
            }),
        },
      },
    },
  };
  const provider = (reference, method) =>
    Effect.tryPromise({
      try: async signal => {
        const response = await fetch(`/effect/${encodeURIComponent(reference)}`, {
          method,
          signal,
        });
        if (!response.ok) throw new Error(`Provider returned ${response.status}`);
        return response.json();
      },
      catch: () => ({ reason: 'provider_unavailable', message: 'Provider request failed.' }),
    });
  const executor = createBrowserCheckpointExecutor({
    task,
    storage: taskStorage,
    leaseMs: 600,
    authorizeRun: () => token !== 'denied',
    readInput: () => undefined,
    publish: async (_run, reference) => {
      const result = await Effect.runPromise(
        Effect.either(
          reconcileTaskEffect(
            () => provider(reference, 'GET'),
            () => provider(reference, 'POST'),
          ),
        ),
      );
      if (result._tag === 'Left') throw result.left;
    },
    onChange: () => {
      if (executor.running === 0) Effect.runSync(Deferred.succeed(done, undefined));
    },
  });
  executor.resume(runId);
  if (action === 'storage-effect-start') return;
  await Effect.runPromise(Deferred.await(done).pipe(Effect.timeout('8 seconds')));
  return Effect.runPromise(taskStorage.loadSource(ref));
};

const executeStorage = ({ action, runId, token }) => {
  if (
    action.startsWith('storage-timer-') ||
    action.startsWith('storage-interaction-') ||
    action.startsWith('storage-event-')
  )
    return executeWait({ action, runId, token });
  if (action.startsWith('storage-effect-')) return executeExternal({ action, runId, token });
  if (action.startsWith('storage-retry-')) return executeRetry({ action, runId });
  if (action === 'storage-legacy-upgrade') return proveLegacyUpgrade();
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
