import { Effect } from 'effect';
import { expect, it, vi } from 'vitest';

import { defineIdempotentTaskEffect } from './idempotent-effect.js';

it('reuses prepared input and key, distinguishes occurrences and stops after expiry', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(100);
  try {
    const execute = vi.fn((input: { name: string; region: string }, key: string) =>
      Effect.succeed({ input, key }),
    );
    const effect = defineIdempotentTaskEffect({ id: 'create', retryWindowMs: 50, execute });
    const run = { taskId: 'CreateCustomer', runId: 'run-1' };
    const input = { region: 'eu', name: 'Ada' };
    const prepared = effect.prepare(run, 'first', input);
    expect(effect.prepare(run, 'second', input).providerKey).not.toBe(prepared.providerKey);
    input.name = 'changed';
    const first = await Effect.runPromise(effect.run(prepared));
    const reloaded = JSON.parse(JSON.stringify(prepared)) as typeof prepared;
    const replay = await Effect.runPromise(
      effect.run({ ...reloaded, input: { name: 'Ada', region: 'eu' } }),
    );
    expect(replay).toEqual(first);
    expect(Object.keys(first.input)).toEqual(['name', 'region']);

    await expect(
      Effect.runPromise(
        Effect.flip(effect.run({ ...prepared, input: { name: 'changed', region: 'eu' } })),
      ),
    ).resolves.toMatchObject({ reason: 'task_effect_checkpoint_invalid' });

    now.mockReturnValue(150);
    await expect(Effect.runPromise(Effect.flip(effect.run(prepared)))).resolves.toMatchObject({
      reason: 'task_effect_outcome_ambiguous',
    });
    expect(execute).toHaveBeenCalledTimes(2);
  } finally {
    now.mockRestore();
  }
});

it('retains definitive provider rejection as an ordinary Task failure', async () => {
  const failure = { reason: 'provider_rejected', message: 'Rejected before writing' };
  const effect = defineIdempotentTaskEffect({
    id: 'create',
    retryWindowMs: 60_000,
    execute: (_input: string) => Effect.fail(failure),
    isDefinitiveFailure: result => result.reason === failure.reason,
  });
  const prepared = effect.prepare(
    { taskId: 'Customer.create', runId: 'rejected' },
    'customer',
    'Ada',
  );
  await expect(Effect.runPromise(Effect.flip(effect.run(prepared)))).resolves.toEqual(failure);
});

it('rejects a retry window outside the provider contract', () => {
  expect(() =>
    defineIdempotentTaskEffect({
      id: 'create',
      retryWindowMs: 0,
      execute: () => Effect.succeed(undefined),
    }),
  ).toThrow(RangeError);
});

it('keeps an ambiguous write out of retries even when its reason is allowlisted', async () => {
  const execute = vi.fn(() =>
    Effect.fail({ reason: 'provider_timeout', message: 'Lost the provider response' }),
  );
  const effect = defineIdempotentTaskEffect<string, never>({
    id: 'create',
    retryWindowMs: 60_000,
    execute,
  });
  const retry = effect.prepareRetry(
    { taskId: 'Customer.create', runId: 'ambiguous' },
    'customer',
    'Ada',
    { maxAttempts: 3, when: ['provider_timeout', 'task_effect_outcome_ambiguous'] },
  );
  await expect(Effect.runPromise(Effect.flip(effect.runAttempt(retry)))).resolves.toMatchObject({
    reason: 'task_effect_outcome_ambiguous',
  });
  expect(execute).toHaveBeenCalledOnce();
});

it('does not schedule an attempt whose backoff reaches the provider deadline', async () => {
  const failure = { reason: 'unavailable', message: 'Rejected before writing' };
  const effect = defineIdempotentTaskEffect<string, never>({
    id: 'create',
    retryWindowMs: 60_000,
    isDefinitiveFailure: () => true,
    execute: () => Effect.fail(failure),
  });
  const retry = effect.prepareRetry(
    { taskId: 'Customer.create', runId: 'deadline' },
    'customer',
    'Ada',
    { maxAttempts: 3, when: [failure.reason], backoff: { kind: 'fixed', delayMs: 60_000 } },
  );
  await expect(Effect.runPromise(Effect.flip(effect.runAttempt(retry)))).resolves.toMatchObject({
    reason: 'task_effect_retry_window_exhausted',
  });
});

it('persists optional policy fields and keeps zero exponential delays at high attempt counts', async () => {
  const failure = { reason: 'unavailable', message: 'Rejected before writing' };
  const effect = defineIdempotentTaskEffect<string, never>({
    id: 'create',
    retryWindowMs: 60_000,
    isDefinitiveFailure: () => true,
    execute: () => Effect.fail(failure),
  });
  const ref = { taskId: 'Customer.create', runId: 'zero-backoff' };
  const policy = { maxAttempts: 1026, when: [failure.reason] };
  expect(
    effect.prepareRetry(ref, 'customer', 'Ada', { ...policy, backoff: undefined }).policy,
  ).toEqual(policy);
  const backoff = { kind: 'exponential' as const, initialMs: 0, maxMs: 100 };
  const retry = effect.prepareRetry(ref, 'customer', 'Ada', {
    ...policy,
    backoff: { ...backoff, multiplier: undefined },
  });
  expect(retry.policy).toEqual({ ...policy, backoff });
  await expect(
    Effect.runPromise(effect.runAttempt({ ...retry, attempt: 1025 })),
  ).resolves.toMatchObject({ kind: 'retry', retry: { attempt: 1026 } });
});
