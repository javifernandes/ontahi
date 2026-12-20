import { Effect } from 'effect';

import { cloneJson, stringifyCanonicalJson } from '../../../value/json.js';
import type {
  DurableEventDeliveryCapability,
  EventDeliveryClaim,
  EventOccurrence,
  EventRuntime,
} from '../events/types.js';

import type {
  TaskEventWaitRequest,
  TaskExecutionCheckpoint,
  TaskRunSource,
  TaskStorage,
  TaskFailure,
  TaskPendingEventWait,
  TaskEventResume,
  TaskRunIdentity,
} from './types.js';

let fallbackWaitIdSequence = 0;

const createWaitId = () =>
  globalThis.crypto?.randomUUID() ?? `event-wait-${Date.now()}-${++fallbackWaitIdSequence}`;

export const materializeTaskEventWait = (
  ref: TaskRunIdentity,
  request: TaskEventWaitRequest,
  registeredDeclarations: ReadonlyMap<string, unknown>,
  nowMs = Date.now(),
): TaskPendingEventWait => {
  const registered = registeredDeclarations.get(request.declaration.id);
  if (registered !== request.declaration) {
    throw {
      reason: 'task_event_not_registered',
      message: `Event ${request.declaration.id}@${request.declaration.version} is not registered for Task waits.`,
      ...ref,
      eventId: request.declaration.id,
      eventVersion: request.declaration.version,
    } satisfies TaskFailure;
  }
  if (
    (request.onTimeout === 'continue' && request.timeoutMs === undefined) ||
    (request.timeoutMs !== undefined &&
      (!Number.isFinite(request.timeoutMs) ||
        request.timeoutMs <= 0 ||
        !Number.isFinite(new Date(nowMs + request.timeoutMs).getTime())))
  ) {
    throw {
      reason: 'task_event_wait_invalid',
      message: 'Task Event wait timeoutMs must be a positive finite number.',
      ...ref,
    } satisfies TaskFailure;
  }

  const createdAt = new Date(nowMs);

  return {
    id: request.id ?? createWaitId(),
    kind: 'event',
    eventId: request.declaration.id,
    eventVersion: request.declaration.version,
    ...(request.correlation ? { correlation: cloneJson(request.correlation) } : {}),
    createdAt: createdAt.toISOString(),
    ...(request.onTimeout === 'continue' ? { onTimeout: 'continue' as const } : {}),
    ...(request.timeoutMs === undefined
      ? {}
      : { timeoutAt: new Date(createdAt.getTime() + request.timeoutMs).toISOString() }),
  };
};

export const eventWaitMatchesOccurrence = (
  wait: Pick<TaskPendingEventWait, 'eventId' | 'eventVersion' | 'correlation'>,
  occurrence: EventOccurrence,
) =>
  wait.eventId === occurrence.eventId &&
  wait.eventVersion === occurrence.eventVersion &&
  Object.entries(wait.correlation ?? {}).every(([key, value]) => {
    const correlation = occurrence.correlation;
    if (!correlation || !Object.prototype.hasOwnProperty.call(correlation, key)) return false;
    const actual = correlation[key];
    return actual !== undefined && stringifyCanonicalJson(actual) === stringifyCanonicalJson(value);
  });

export const taskEventWaitSubscriptionId = (ref: TaskRunIdentity, waitId: string) =>
  `task:${ref.taskId}:${ref.runId}:event-wait:${waitId}`;

export const createTaskEventResume = (
  wait: TaskPendingEventWait,
  claim: EventDeliveryClaim,
): TaskEventResume => ({
  kind: 'event',
  waitId: wait.id,
  eventId: claim.delivery.occurrence.eventId,
  eventVersion: claim.delivery.occurrence.eventVersion,
  occurrenceId: claim.delivery.occurrence.occurrenceId,
  occurredAt: claim.delivery.occurrence.occurredAt,
  deliveryId: claim.delivery.deliveryId,
  subscriptionId: claim.delivery.subscriptionId,
  attempt: claim.delivery.attempt,
  claimId: claim.claimId,
  consumerId: claim.consumerId,
  leaseExpiresAt: claim.leaseExpiresAt,
  ...(claim.delivery.occurrence.causation?.kind === 'ingress'
    ? {
        ingress: {
          provider: claim.delivery.occurrence.causation.provider,
          receivedAt: claim.delivery.occurrence.causation.receivedAt,
          ...(claim.delivery.occurrence.causation.event
            ? { event: claim.delivery.occurrence.causation.event }
            : {}),
          ...(claim.delivery.occurrence.causation.deliveryId
            ? { deliveryId: claim.delivery.occurrence.causation.deliveryId }
            : {}),
        },
      }
    : {}),
});

export const requireTaskEventDelivery = (runtime: EventRuntime | undefined) => {
  if (
    !runtime?.durableDelivery ||
    !runtime.capabilities.retention ||
    !runtime.capabilities.durableAcceptance ||
    !runtime.capabilities.durableDelivery ||
    !runtime.capabilities.acknowledgement
  ) {
    throw new TypeError('A durable Event Runtime with retention and acknowledgement is required.');
  }
  return runtime.durableDelivery;
};

export const createTaskEventCheckpoint = (
  checkpoint: TaskExecutionCheckpoint,
  wait: TaskPendingEventWait,
  claim: EventDeliveryClaim,
): TaskExecutionCheckpoint => ({
  version: 1,
  state: checkpoint.state,
  eventOccurrence: cloneJson(claim.delivery.occurrence),
  eventResume: createTaskEventResume(wait, claim),
});

const runTaskEffect = async <T>(effect: Effect.Effect<T, TaskFailure>): Promise<T> => {
  const result = await Effect.runPromise(Effect.either(effect));
  if (result._tag === 'Left') throw result.left;
  return result.right;
};

type EventWaitStorage = Pick<TaskStorage, 'claimEvent' | 'cancelEvent' | 'loadSource'>;
type EventWaitPollOptions = {
  /** Caller must bind both stores to the same transaction. */
  settleInTransaction: true;
};
export type TaskEventWaitDelivery = Pick<
  DurableEventDeliveryCapability,
  'register' | 'claim' | 'acknowledge' | 'release' | 'cancel'
>;

/** Run one Event poll under the worker's exclusive Task claim. */
export const pollTaskEventWait = async (
  storage: EventWaitStorage,
  source: TaskRunSource,
  runtime: EventRuntime | undefined,
  readClock?: () => Promise<number>,
  options?: EventWaitPollOptions,
) =>
  source.checkpoint?.eventWait
    ? pollTaskEventDelivery(storage, source, requireTaskEventDelivery(runtime), readClock, options)
    : undefined;

export const pollTaskEventDelivery = async (
  storage: EventWaitStorage,
  source: TaskRunSource,
  delivery: TaskEventWaitDelivery,
  readClock: () => Promise<number> = async () => Date.now(),
  options?: EventWaitPollOptions,
) => {
  const checkpoint = source.checkpoint;
  const wait = checkpoint?.eventWait;
  if (!wait) return undefined;
  const subscriptionId = taskEventWaitSubscriptionId(source, wait.id);
  const deadline = wait.timeoutAt === undefined ? undefined : Date.parse(wait.timeoutAt);
  const expired = deadline !== undefined && deadline <= (await readClock());
  if (expired && wait.onTimeout !== 'continue') {
    const snapshot = await runTaskEffect(
      storage.cancelEvent(source, wait.id, 'failed', {
        code: 'task_event_wait_timed_out',
        message: `Timed out waiting for Event ${wait.eventId}@${wait.eventVersion}.`,
      }),
    );
    await delivery.cancel(subscriptionId);
    return snapshot;
  }

  await delivery.register({
    id: subscriptionId,
    eventId: wait.eventId,
    eventVersion: wait.eventVersion,
    ...(wait.correlation ? { correlation: wait.correlation } : {}),
  });
  const claim = await delivery.claim(subscriptionId, {
    consumerId: `task-runtime:${source.taskId}:${source.runId}`,
    leaseMs: 1_000,
  });
  if (
    wait.onTimeout === 'continue' &&
    deadline !== undefined &&
    (!claim || Date.parse(claim.delivery.occurrence.occurredAt) >= deadline)
  ) {
    if (deadline > (await readClock())) {
      if (claim) await delivery.release(claim);
      return undefined;
    }
    const snapshot = await runTaskEffect(
      storage.claimEvent(source, wait.id, { version: 1, state: checkpoint.state }),
    );
    if (snapshot) await delivery.cancel(subscriptionId);
    else if (claim) await delivery.release(claim);
    return snapshot;
  }
  if (!claim) return undefined;
  if (!eventWaitMatchesOccurrence(wait, claim.delivery.occurrence)) {
    await delivery.release(claim);
    return undefined;
  }

  const next = createTaskEventCheckpoint(checkpoint, wait, claim);
  const snapshot = await runTaskEffect(
    storage.claimEvent(
      source,
      wait.id,
      options?.settleInTransaction ? { ...next, eventSettled: true } : next,
    ),
  );
  if (snapshot && options?.settleInTransaction) {
    await delivery.acknowledge(claim);
    await delivery.cancel(subscriptionId);
  }
  if (!snapshot) {
    const latest = await runTaskEffect(storage.loadSource(source));
    if (latest.status === 'waiting' && latest.checkpoint?.eventWait?.id === wait.id) {
      await delivery.release(claim);
    } else {
      await delivery.cancel(subscriptionId);
    }
  }
  return snapshot;
};

/** Settle the delivery recorded by the Task before running its continuation. */
export const settleTaskEventCheckpoint = async (
  checkpoint: TaskExecutionCheckpoint | undefined,
  runtime: EventRuntime | undefined,
) => {
  const resume = checkpoint?.eventResume;
  const occurrence = checkpoint?.eventOccurrence;
  if (!resume || !occurrence || checkpoint.eventSettled) return;
  const delivery = requireTaskEventDelivery(runtime);
  await delivery
    .acknowledge({
      claimId: resume.claimId,
      consumerId: resume.consumerId,
      leaseExpiresAt: resume.leaseExpiresAt,
      delivery: {
        kind: 'event-delivery',
        deliveryId: resume.deliveryId,
        subscriptionId: resume.subscriptionId,
        attempt: resume.attempt,
        occurrence,
      },
    })
    .catch(() => {
      // A previous worker may already have acknowledged the claim, or its lease may have expired.
      // The persisted checkpoint is authoritative. Cancel routing before continuing.
    });
  await delivery.cancel(resume.subscriptionId);
};
