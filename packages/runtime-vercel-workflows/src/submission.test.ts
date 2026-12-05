import { createInMemoryTaskStorage } from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';
import { expect, it, vi } from 'vitest';

import { createVercelWorkflowSubmission } from './submission.js';

it('rejects an expired submission owner before and after takeover', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const storage = createInMemoryTaskStorage();
    const ref = { taskId: 'Fixture.submission', runId: 'original' };
    await Effect.runPromise(storage.create({ ...ref, runtime: { name: 'vercel-workflow' } }));
    const store = { ...storage, readTimerClock: () => Effect.sync(Date.now) };
    const leaseMs = 1_000;
    const first = createVercelWorkflowSubmission(store, leaseMs);
    const second = createVercelWorkflowSubmission(store, leaseMs);
    const owner = (await Effect.runPromise(first.claim(ref)))!;
    expect(owner).toMatchObject(ref);
    expect(await Effect.runPromise(second.claim(ref))).toBeUndefined();

    vi.setSystemTime(Date.now() + 500);
    expect(await Effect.runPromise(first.renew(owner))).toBeDefined();
    vi.setSystemTime(Date.now() + 500);
    expect(await Effect.runPromise(second.claim(ref))).toBeUndefined();

    vi.setSystemTime(Date.now() + leaseMs);
    expect(await Effect.runPromise(first.attach(owner, 'stale-workflow'))).toBeUndefined();
    const replacement = (await Effect.runPromise(second.claim(ref)))!;
    expect(replacement.token).not.toBe(owner.token);
    expect(await Effect.runPromise(first.renew(owner))).toBeUndefined();
    expect(await Effect.runPromise(second.attach(replacement, 'original-workflow'))).toBeDefined();
    expect(await Effect.runPromise(first.attach(owner, 'stale-workflow'))).toBeUndefined();
    expect(await Effect.runPromise(second.claim(ref))).toBeUndefined();
    expect(await Effect.runPromise(storage.loadSource(ref))).toMatchObject({
      runtime: { name: 'vercel-workflow', runId: 'original-workflow' },
    });
  } finally {
    vi.useRealTimers();
  }
});

it('requires a storage clock and conditional writes for submission leases', () => {
  const storage = createInMemoryTaskStorage();
  expect(() => createVercelWorkflowSubmission(storage)).toThrow('storage clock');
  expect(() => createVercelWorkflowSubmission(storage, 0)).toThrow(RangeError);
});
