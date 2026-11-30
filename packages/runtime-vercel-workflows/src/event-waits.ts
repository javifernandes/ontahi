import {
  requireDurableEventDelivery,
  type EventDeliveryClaim,
  type EventOccurrence,
} from '@ontahi/core/runtime/server';
import {
  createTaskEventResume,
  eventWaitMatchesOccurrence,
  materializeTaskEventWait,
  taskEventWaitSubscriptionId,
  type TaskEventWaitRequest,
  type TaskExecutionCheckpoint,
  type TaskExecutionState,
  type TaskFailure,
  type TaskRunIdentity,
  type TaskStorage,
} from '@ontahi/core/runtime/server/tasks';
import { cloneJson } from '@ontahi/core/value/json';
import { Effect } from 'effect';

import type { VercelWorkflowTaskEvents } from './contracts.js';

type EventWaitStore = Pick<TaskStorage, 'loadSource' | 'update' | 'claimEvent' | 'cancelEvent'>;

type EventWaitResult =
  | { readonly kind: 'resumed'; readonly occurrence?: EventOccurrence }
  | { readonly kind: 'stopped' }
  | { readonly kind: 'waiting' };

const EVENT_WAIT_POLL_INTERVAL_MS = 1_000;
const EVENT_DELIVERY_OPERATION_ATTEMPTS = 3;

const isStaleDeliveryClaim = (error: unknown) =>
  error instanceof Error && error.message.includes('is stale or already settled');

const runTaskEffect = async <TValue>(effect: Effect.Effect<TValue, TaskFailure>) => {
  const result = await Effect.runPromise(effect.pipe(Effect.either));
  if (result._tag === 'Left') throw result.left;
  return result.right;
};

const unavailableFailure = (ref: TaskRunIdentity, error: unknown): TaskFailure => ({
  reason: 'task_event_runtime_unavailable',
  message: error instanceof Error ? error.message : String(error),
  ...ref,
});

export const waitForVercelWorkflowEvent = async ({
  ref,
  state,
  request,
  store,
  events,
  sleep,
  now = () => Date.now(),
  pollOnce = false,
}: {
  ref: TaskRunIdentity;
  state: TaskExecutionState;
  request?: TaskEventWaitRequest;
  store: EventWaitStore;
  events: VercelWorkflowTaskEvents;
  sleep(milliseconds: number): Promise<void>;
  now?: () => number;
  pollOnce?: boolean;
}): Promise<EventWaitResult> => {
  const declarations = new Map(
    events.declarations.map(declaration => [declaration.id, declaration]),
  );
  const materializedWait = request && materializeTaskEventWait(ref, request, declarations, now());
  const initialSource = await runTaskEffect(store.loadSource(ref));
  if (
    initialSource.status !== 'queued' &&
    initialSource.status !== 'running' &&
    initialSource.status !== 'waiting'
  ) {
    return { kind: 'stopped' };
  }
  const pendingWait =
    initialSource.status === 'waiting' ? initialSource.checkpoint?.eventWait : undefined;
  if (
    pendingWait &&
    materializedWait &&
    (pendingWait.eventId !== materializedWait.eventId ||
      pendingWait.eventVersion !== materializedWait.eventVersion ||
      pendingWait.onTimeout !== materializedWait.onTimeout ||
      (request?.id !== undefined && pendingWait.id !== request.id) ||
      JSON.stringify(pendingWait.correlation ?? {}) !==
        JSON.stringify(materializedWait.correlation ?? {}))
  ) {
    throw {
      reason: 'task_event_wait_mismatch',
      message: 'Persisted Task Event wait does not match the current execution transition.',
      ...ref,
    } satisfies TaskFailure;
  }
  const wait = pendingWait ?? materializedWait;
  if (!wait) return { kind: 'stopped' };
  let delivery;
  try {
    delivery = requireDurableEventDelivery(events.runtime);
  } catch (error) {
    throw unavailableFailure(ref, error);
  }
  const subscriptionId = taskEventWaitSubscriptionId(ref, wait.id);
  const consumerId = `task-runtime:${ref.taskId}:${ref.runId}`;
  const retry = async <TValue>(operation: () => Promise<TValue>, attempt = 1): Promise<TValue> => {
    try {
      return await operation();
    } catch (error) {
      if (isStaleDeliveryClaim(error) || attempt >= EVENT_DELIVERY_OPERATION_ATTEMPTS) {
        throw error;
      }
      await sleep(EVENT_WAIT_POLL_INTERVAL_MS);
      return retry(operation, attempt + 1);
    }
  };
  await retry(() =>
    delivery.register({
      id: subscriptionId,
      eventId: wait.eventId,
      eventVersion: wait.eventVersion,
      ...(wait.correlation ? { correlation: wait.correlation } : {}),
    }),
  );
  if (!pendingWait) {
    const written = await Effect.runPromise(
      store
        .update(ref, {
          status: 'waiting',
          checkpoint: { version: 1, state: cloneJson(state), eventWait: wait },
        })
        .pipe(Effect.either),
    );
    if (written._tag === 'Left') {
      if (written.left.reason !== 'task_execution_stopped') throw written.left;
      await retry(() => delivery.cancel(subscriptionId));
      return { kind: 'stopped' };
    }
  }

  const resolveDeadline = async (
    deadline: number,
    state: TaskExecutionCheckpoint['state'],
    claim: EventDeliveryClaim | undefined,
  ): Promise<EventWaitResult> => {
    if (deadline > now()) {
      if (claim) await retry(() => delivery.release(claim));
      return waitForNextPoll();
    }
    const snapshot = await runTaskEffect(
      store.claimEvent(ref, wait.id, { version: 1, state: cloneJson(state) }),
    );
    if (!snapshot) return { kind: 'stopped' };
    await retry(() => delivery.cancel(subscriptionId));
    return { kind: 'resumed' };
  };

  const poll = async (): Promise<EventWaitResult> => {
    const source = await runTaskEffect(store.loadSource(ref));
    if (source.status !== 'waiting' || source.checkpoint?.eventWait?.id !== wait.id) {
      await retry(() => delivery.cancel(subscriptionId));
      return { kind: 'stopped' };
    }
    const deadline = wait.timeoutAt === undefined ? undefined : Date.parse(wait.timeoutAt);
    if (wait.onTimeout !== 'continue' && deadline !== undefined && deadline <= now()) {
      await runTaskEffect(
        store.cancelEvent(ref, wait.id, 'failed', {
          code: 'task_event_wait_timed_out',
          message: `Timed out waiting for Event ${wait.eventId}@${wait.eventVersion}.`,
        }),
      );
      await retry(() => delivery.cancel(subscriptionId));
      return { kind: 'stopped' };
    }

    let claim;
    try {
      claim = await delivery.claim(subscriptionId, { consumerId, leaseMs: 1_000 });
    } catch {
      return waitForNextPoll();
    }
    if (claim && !eventWaitMatchesOccurrence(wait, claim.delivery.occurrence)) {
      await retry(() => delivery.release(claim));
      return waitForNextPoll();
    }
    if (
      wait.onTimeout === 'continue' &&
      deadline !== undefined &&
      (!claim || Date.parse(claim.delivery.occurrence.occurredAt) >= deadline)
    ) {
      return resolveDeadline(deadline, source.checkpoint.state, claim);
    }
    if (!claim) {
      return waitForNextPoll();
    }

    const checkpoint = {
      version: 1 as const,
      state: cloneJson(source.checkpoint.state),
      eventOccurrence: cloneJson(claim.delivery.occurrence),
      eventResume: createTaskEventResume(wait, claim),
    };
    const snapshot = await runTaskEffect(store.claimEvent(ref, wait.id, checkpoint));
    if (!snapshot) {
      const latest = await runTaskEffect(store.loadSource(ref));
      if (latest.status === 'waiting') {
        await retry(() => delivery.release(claim));
        return waitForNextPoll();
      }
      await retry(() => delivery.acknowledge(claim));
      await retry(() => delivery.cancel(subscriptionId));
      return { kind: 'stopped' };
    }

    await retry(() => delivery.acknowledge(claim));
    await retry(() => delivery.cancel(subscriptionId));
    return { kind: 'resumed', occurrence: checkpoint.eventOccurrence };
  };

  const waitForNextPoll = async (): Promise<EventWaitResult> => {
    if (pollOnce) return { kind: 'waiting' };
    await sleep(EVENT_WAIT_POLL_INTERVAL_MS);
    return poll();
  };
  return poll();
};
