import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import {
  applyTaskRunSourcePatch,
  createTaskStorageAdapter,
  defineIdempotentTaskEffect,
  effect,
} from '@ontahi/core/runtime/server/tasks';
import { defineEvent } from '@ontahi/core/runtime/server';
import { graphSchema } from '@ontahi/core';
import { Effect } from 'effect';

const path = resolve('task-run.json');

const save = source => {
  writeFileSync(`${path}.new`, JSON.stringify(source));
  renameSync(`${path}.new`, path);
  return source;
};
const load = () => JSON.parse(readFileSync(path, 'utf8'));
const unsupported = async () => {
  throw new Error('This fixture only implements single-run persistence.');
};

const createSource = input =>
  save({
    ...input,
    trigger: input.trigger ?? { cause: 'system' },
    status: 'queued',
    updatedAt: new Date().toISOString(),
  });

const fileStorage = createTaskStorageAdapter({
  create: async input => createSource(input),
  admit: async (input, admission) => {
    if (!existsSync(path)) {
      return {
        created: true,
        source: createSource({
          ...input,
          admissionKey: admission.key,
          admissionPolicy: admission.policy,
        }),
      };
    }
    const source = load();
    if (
      source.taskId !== input.taskId ||
      source.admissionKey !== admission.key ||
      source.admissionPolicy !== admission.policy
    )
      throw new Error('This fixture only supports one Task admission key.');
    return { created: false, source };
  },
  load: async ref => {
    const source = load();
    if (source.taskId !== ref.taskId || source.runId !== ref.runId)
      throw new Error('Run identity mismatch.');
    return source;
  },
  update: async (_ref, patch) =>
    save(applyTaskRunSourcePatch(load(), patch, new Date().toISOString())),
  updateIfStatus: async (_ref, status, patch, expected) => {
    const current = load();
    if (
      current.status !== status ||
      (expected && JSON.stringify(current.runtime) !== JSON.stringify(expected.runtime))
    )
      return undefined;
    return save(applyTaskRunSourcePatch(current, patch, new Date().toISOString()));
  },
  claim: async (_ref, kind, waitId, checkpoint) => {
    const current = load();
    if (current.status !== 'waiting' || current.checkpoint?.[kind]?.id !== waitId) return undefined;
    return save(
      applyTaskRunSourcePatch(current, { status: 'running', checkpoint }, new Date().toISOString()),
    );
  },
  claimTimer: async (_ref, timerId, checkpoint) => {
    const current = load();
    if (current.status !== 'waiting' || current.checkpoint?.timer?.id !== timerId) return undefined;
    return save(
      applyTaskRunSourcePatch(current, { status: 'running', checkpoint }, new Date().toISOString()),
    );
  },
  cancelEvent: unsupported,
  listRecent: unsupported,
  listRecentForActor: unsupported,
  listBySubject: unsupported,
});

const require = createRequire(resolve('package.json'));
const postgres = process.env.FIXTURE_CLAIM_DATABASE_URL
  ? require(process.env.ONTAHI_POSTGRES_TASKS_PATH)
  : undefined;
const pool = postgres
  ? new (require(process.env.FIXTURE_PG_MODULE).Pool)({
      connectionString: process.env.FIXTURE_CLAIM_DATABASE_URL,
    })
  : undefined;

export let storage = pool ? postgres.createPostgresTaskStorage({ pool }) : fileStorage;
let entityStorageInitialization;
let retainedEventRuntime;
const initializeEntityStorage = async () => {
  if (!pool || !process.env.FIXTURE_ENTITY_TASK_STORAGE) return;
  entityStorageInitialization ??= postgres
    .createPostgresEntityTasks({ pool, retainedEvents: true })
    .then(binding => {
      // Use the same Core instance as the adapter when the SDK bundles this step.
      const { ontahi } = createRequire(process.env.ONTAHI_POSTGRES_TASKS_PATH)(
        '@ontahi/core/runtime/server',
      );
      ontahi({ storage: binding.storage, entities: [binding.entity], tasks: binding.tasks });
      storage = binding.tasks.storage;
      retainedEventRuntime = binding.eventRuntime;
    });
  await entityStorageInitialization;
};

export const initializeStorage = async () => {
  if (process.env.FIXTURE_ENTITY_TASK_STORAGE) {
    await initializeEntityStorage();
  } else if (process.env.FIXTURE_INIT_TASK_STORAGE) {
    for (const sql of postgres.createPostgresTaskSchemaSql()) await pool.query(sql);
  }
};

const remoteCustomer = effect.reconcilable({
  lookup: (_input, reference) =>
    Effect.tryPromise({
      try: async () => {
        const response = await fetch(`${process.env.FIXTURE_PROVIDER_URL}/${reference}`);
        if (response.status === 404) return { kind: 'confirmed-absent' };
        if (!response.ok) return { kind: 'unknown' };
        return { kind: 'found', result: await response.json() };
      },
      catch: () => ({ reason: 'provider_lookup_failed', message: 'Fixture lookup failed.' }),
    }),
  execute: (input, reference) =>
    Effect.tryPromise({
      try: async () => {
        const response = await fetch(`${process.env.FIXTURE_PROVIDER_URL}/${reference}`, {
          method: 'POST',
          body: JSON.stringify(input),
        });
        if (!response.ok) throw new Error('Fixture write failed.');
        return response.json();
      },
      catch: () => ({ reason: 'provider_write_failed', message: 'Fixture write failed.' }),
    }),
});

const retryAttemptsPath = resolve('retry-attempts.jsonl');
const unavailable = { reason: 'provider_unavailable', message: 'Rejected before writing.' };
const retryCreateCustomer = attempt =>
  defineIdempotentTaskEffect({
    id: 'retry-create-customer',
    retryWindowMs: 60_000,
    isDefinitiveFailure: failure => failure.reason === unavailable.reason,
    execute: (input, providerKey) =>
      Effect.suspend(() => {
        appendFileSync(
          retryAttemptsPath,
          `${JSON.stringify({ input, providerKey, pid: process.pid, calledAt: Date.now() })}\n`,
        );
        return attempt > 1 && process.env.FIXTURE_RETRY === 'success'
          ? Effect.succeed({ id: 'customer-1', name: input })
          : Effect.fail(unavailable);
      }),
  });

export const task = {
  id: 'Fixture.recover',
  execution: {
    initial: () => {
      throw new Error('Execution must restore the persisted Ontahí checkpoint.');
    },
    steps: {
      resume: {
        run: ({ state, event }) => {
          if (process.env.FIXTURE_TIMER === '1' || process.env.FIXTURE_EVENT_RACE === '1') {
            appendFileSync(resolve('timer-continuations.log'), `${process.pid}\n`);
          }
          const { effect: prepared, retry, ...checkpoint } = state;
          const finish = customer => ({
            kind: 'complete',
            result: {
              ...checkpoint,
              resumedByPid: process.pid,
              ...(process.env.FIXTURE_EVENT_RACE === '1'
                ? { winner: event?.occurrenceId ?? 'timeout' }
                : {}),
              ...(customer ? { customer } : {}),
            },
          });
          if (retry) {
            return retryCreateCustomer(retry.attempt)
              .runAttempt(retry)
              .pipe(
                Effect.map(attempt =>
                  attempt.kind === 'success'
                    ? finish(attempt.result)
                    : {
                        kind: 'timer',
                        dueAt: attempt.dueAt,
                        state: { ...state, retry: attempt.retry },
                      },
                ),
              );
          }
          return prepared
            ? remoteCustomer.run(prepared).pipe(Effect.map(finish))
            : Effect.succeed(finish());
        },
      },
    },
  },
  run: () => Effect.dieMessage('Explicit execution required.'),
};

export const writeCheckpoint = async ref => {
  await initializeEntityStorage();
  const source = await Effect.runPromise(storage.loadSource(ref));
  if (source.checkpoint) throw new Error('The completed Workflow step ran twice.');
  await Effect.runPromise(
    storage.update(ref, {
      status: 'waiting',
      checkpoint: {
        version: 1,
        state: {
          step: 'resume',
          token: 'saved-value',
          writtenByPid: process.pid,
          ...(process.env.FIXTURE_PROVIDER_URL
            ? { effect: remoteCustomer.prepare(ref, 'create-customer', { name: 'Ada' }) }
            : {}),
        },
      },
    }),
  );
};

export const restoreCheckpoint = async ref => {
  await initializeEntityStorage();
  if (process.env.FIXTURE_HOLD_FIRST_FLOW) {
    appendFileSync(resolve('queue-continuations.jsonl'), `${JSON.stringify(ref)}\n`);
  }
  const { createVercelWorkflowTaskExecutor } = await import(process.env.ONTAHI_EXECUTOR_URL);
  const executor = createVercelWorkflowTaskExecutor({
    taskRunStore: storage,
    getTaskDefinition: id => (id === task.id ? task : undefined),
  });
  return executor.runTask(ref, () => Promise.reject(new Error('Unexpected generated step')));
};

export const writeTimerCheckpoint = async ref => {
  await initializeEntityStorage();
  const { createVercelTaskTimer, parkVercelTaskTimer } = await import(
    process.env.ONTAHI_LIFECYCLE_URL
  );
  const state = { step: 'resume', token: 'saved-value', writtenByPid: process.pid };
  let dueAtMs = Date.now() + 8_000;
  if (process.env.FIXTURE_RETRY) {
    const retryEffect = retryCreateCustomer(1);
    const prepared = retryEffect.prepareRetry(ref, 'customer-1', 'Ada', {
      maxAttempts: 2,
      when: [unavailable.reason],
      backoff: { kind: 'fixed', delayMs: 8000 },
    });
    const attempt = await Effect.runPromise(retryEffect.runAttempt(prepared));
    if (attempt.kind !== 'retry') throw new Error('Expected a provider retry.');
    state.retry = attempt.retry;
    dueAtMs = Date.parse(attempt.dueAt);
  }
  const timer = createVercelTaskTimer(dueAtMs);
  const waiting = await Effect.runPromise(parkVercelTaskTimer(storage, ref, state, timer));
  if (!waiting) throw new Error('Timer could not be parked.');
  return timer;
};

export const restoreTimerCheckpoint = async (ref, timer) => {
  await initializeEntityStorage();
  const { claimVercelTaskTimer } = await import(process.env.ONTAHI_LIFECYCLE_URL);
  if (Date.now() < timer.dueAtMs) throw new Error('Local World resumed before the timer deadline.');
  const source = await Effect.runPromise(storage.loadSource(ref));
  const claimed = await Effect.runPromise(
    claimVercelTaskTimer(storage, ref, timer, source.checkpoint.state),
  );
  if (!claimed) {
    throw new Error(
      `Timer could not be claimed from ${source.status}: ${JSON.stringify(source.error ?? source.checkpoint)}`,
    );
  }
  return restoreCheckpoint(ref);
};

const ready = defineEvent({
  id: 'FixtureReady',
  version: 1,
  description: 'A retained Event for the deadline fixture.',
  payload: graphSchema.object({}),
});
const occurrencesFile = resolve('event-race-occurrences.jsonl');

export const acceptRaceEvent = async occurrenceId => {
  if (retainedEventRuntime) return retainedEventRuntime.accept(ready.emit({}));
  const occurrence = {
    kind: 'event-occurrence',
    occurrenceId,
    eventId: ready.id,
    eventVersion: ready.version,
    occurredAt: new Date().toISOString(),
    payload: {},
  };
  appendFileSync(occurrencesFile, `${JSON.stringify(occurrence)}\n`);
  return occurrence;
};

const eventRuntime = {
  capabilities: {
    retention: true,
    durableAcceptance: true,
    durableDelivery: true,
    acknowledgement: true,
  },
  durableDelivery: {
    register: async () => {},
    claim: async (subscriptionId, { consumerId }) => {
      if (!existsSync(occurrencesFile)) return undefined;
      const [entry] = readFileSync(occurrencesFile, 'utf8').split('\n');
      const occurrence = JSON.parse(entry);
      return {
        claimId: occurrence.occurrenceId,
        consumerId,
        leaseExpiresAt: new Date(Date.now() + 1000).toISOString(),
        delivery: {
          kind: 'event-delivery',
          deliveryId: occurrence.occurrenceId,
          subscriptionId,
          attempt: 1,
          occurrence,
        },
      };
    },
    release: async () => {},
    acknowledge: async () => {},
    cancel: async () => {},
  },
};

export const pollRaceEvent = async ref => {
  await initializeEntityStorage();
  const { waitForVercelWorkflowEvent } = await import(process.env.ONTAHI_EVENT_WAITS_URL);
  const source = await Effect.runPromise(storage.loadSource(ref));
  if (source.status === 'completed') return { kind: 'completed', result: source.result };
  if (source.status === 'running' && source.checkpoint && !source.checkpoint.eventWait) {
    return { kind: 'completed', result: await restoreCheckpoint(ref) };
  }
  const state = source.checkpoint?.state ?? {
    step: 'resume',
    token: 'saved-value',
    writtenByPid: process.pid,
  };
  const result = await waitForVercelWorkflowEvent({
    ref,
    state,
    ...(source.checkpoint?.eventWait
      ? {}
      : {
          request: {
            id: 'ready',
            declaration: ready,
            ...(!retainedEventRuntime || process.env.FIXTURE_ENTITY_EVENT_DEADLINE === '1'
              ? { timeoutMs: 8000, onTimeout: 'continue' }
              : {}),
          },
        }),
    store: storage,
    events: { runtime: retainedEventRuntime ?? eventRuntime, declarations: [ready] },
    sleep: milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
    pollOnce: true,
  });
  if (result.kind === 'resumed') {
    return { kind: 'completed', result: await restoreCheckpoint(ref) };
  }
  return result;
};

export const inspectRetainedDeliveries = async ref => {
  const { taskEventWaitSubscriptionId } = require('@ontahi/core/runtime/server/tasks');
  return retainedEventRuntime?.deliveryInspection?.inspect(
    taskEventWaitSubscriptionId(ref, 'ready'),
    { limit: 10 },
  );
};
