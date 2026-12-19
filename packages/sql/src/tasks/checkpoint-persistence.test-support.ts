import type { TaskRunIdentity, TaskRunSource } from '@ontahi/core/runtime/server';
import type { TaskExecutionCheckpoint } from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';
import { expect } from 'vitest';

import type { CheckpointPersistence } from './checkpoint-persistence.js';

export const checkpointRef = (runId: 'fencing' | 'event'): TaskRunIdentity => ({
  taskId: 'WorkerPersistenceContract',
  runId,
});

export const checkpointWait = {
  version: 1,
  state: { step: 'finish', draft: 'durable draft' },
  eventWait: {
    kind: 'event',
    id: 'ready',
    eventId: 'PersistenceReportReady',
    eventVersion: 1,
    createdAt: '2026-10-15T00:00:00.000Z',
    correlation: { reportId: 'persistence' },
  },
} as const satisfies TaskExecutionCheckpoint;

export type CheckpointConformance = {
  first: CheckpointPersistence;
  second: CheckpointPersistence;
  seed(ref: TaskRunIdentity, checkpoint: TaskExecutionCheckpoint): Promise<void>;
  moveBeforeRenewal(): Promise<void>;
  movePastOriginalDeadline(): Promise<void>;
  expireRenewedLease(): Promise<void>;
  read(ref: TaskRunIdentity): Promise<Pick<TaskRunSource, 'checkpoint' | 'status' | 'result'>>;
  publishRetainedEvent(): Promise<string>;
  failAfterCheckpoint(): Promise<() => Promise<void>>;
  delivery(): Promise<{ state: string; attempt: number; occurrenceId: string }>;
};

export async function verifyCheckpointPersistence(scenario: CheckpointConformance) {
  const run = Effect.runPromise;
  const { first, second } = scenario;
  const fencing = checkpointRef('fencing');
  const draft = { version: 1, state: { step: 'finish', draft: 'saved by first' } } as const;
  await scenario.seed(fencing, { version: 1, state: { step: 'prepare' } });
  const initial = (await run(first.claim(fencing)))?.lease;
  if (!initial) throw new Error('First worker did not acquire the run.');
  await expect(run(second.claim(fencing))).resolves.toBeUndefined();
  await run(first.write(fencing, initial, { checkpoint: draft, status: 'running' }));
  await scenario.moveBeforeRenewal();
  await run(first.renew(fencing, initial));
  await scenario.movePastOriginalDeadline();
  await expect(run(second.claim(fencing))).resolves.toBeUndefined();

  await scenario.expireRenewedLease();
  const recovered = (await run(second.claim(fencing)))?.lease;
  if (!recovered) throw new Error('Second worker did not recover the run.');
  expect(recovered.epoch).toBe(initial.epoch + 1);
  expect(await scenario.read(fencing)).toMatchObject({ status: 'running', checkpoint: draft });
  await expect(run(second.load(fencing, recovered))).resolves.toMatchObject({ checkpoint: draft });
  for (const stale of [
    first.renew(fencing, initial),
    first.load(fencing, initial),
    first.write(fencing, initial, { status: 'completed', result: 'stale write' }),
  ]) {
    expect(await run(Effect.either(stale))).toMatchObject({
      _tag: 'Left',
      left: { reason: 'task_worker_lease_lost' },
    });
  }
  await run(
    second.write(fencing, recovered, {
      status: 'completed',
      result: 'recovered',
      checkpoint: null,
    }),
  );
  expect(await scenario.read(fencing)).toMatchObject({ status: 'completed', result: 'recovered' });

  expect((await scenario.read(fencing)).checkpoint).toBeUndefined();

  const event = checkpointRef('event');
  await scenario.seed(event, checkpointWait);
  const occurrenceId = await scenario.publishRetainedEvent();
  const before = await scenario.read(event);
  const delivery = await scenario.delivery();
  expect(delivery).toEqual({ state: 'pending', attempt: 0, occurrenceId });
  const restore = await scenario.failAfterCheckpoint();
  try {
    const failed = await run(Effect.either(first.claim(event)));
    if (failed._tag !== 'Left')
      throw new Error('Expected settlement to fail after the checkpoint write.');
    expect(failed.left.cause ?? failed.left.message).toMatch(
      /forced (atomic settlement|event consumption) rollback/,
    );
    expect(await scenario.read(event)).toEqual(before);
    expect(await scenario.delivery()).toEqual(delivery);
  } finally {
    await restore();
  }

  const claims = await Promise.all([run(first.claim(event)), run(second.claim(event))]);
  expect(claims.filter(result => result?.lease)).toEqual([
    { lease: { id: expect.any(String), epoch: 1 } },
  ]);
  expect(await scenario.read(event)).toMatchObject({
    status: 'running',
    checkpoint: {
      state: checkpointWait.state,
      eventSettled: true,
      eventResume: { occurrenceId, attempt: 1 },
    },
  });
  expect((await scenario.read(event)).checkpoint).not.toHaveProperty('eventWait');
  expect(await scenario.delivery()).toEqual({ state: 'acknowledged', attempt: 1, occurrenceId });
}
