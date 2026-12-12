import { Effect } from 'effect';
import { afterEach, expect, it, vi } from 'vitest';

import { captureRuntimeTraceContext, traceRuntimeEffect } from '../operation-host.js';

import { configureServerRuntime, resetServerRuntimeForTests } from './config.js';

afterEach(resetServerRuntimeForTests);

it('links recovered attempts to admission and reports failures without payload attributes', async () => {
  const admission = { traceId: '1'.repeat(32), spanId: '2'.repeat(16), traceFlags: 1 };
  const span = {};
  const markSuccess = vi.fn();
  const markFailure = vi.fn();
  const started = vi.fn();
  configureServerRuntime({
    telemetry: {
      captureTraceContext: () => admission,
      withSpan: async (name, options, run) => {
        started(name, options);
        return run(span);
      },
      markSuccess,
      markFailure,
      getRuntimeAttributes: () => ({}),
    },
  });

  const link = captureRuntimeTraceContext();
  expect(link).toEqual(admission);
  const name = 'ontahi.runtime.task.attempt';
  const options = { links: [link!] };
  await expect(
    Effect.runPromise(traceRuntimeEffect(name, Effect.void, undefined, options)),
  ).resolves.toBeUndefined();
  await expect(
    Effect.runPromise(
      traceRuntimeEffect(name, Effect.fail('publication failed'), undefined, options),
    ),
  ).rejects.toThrow('publication failed');

  expect(started.mock.calls).toEqual([
    [name, { links: [admission] }],
    [name, { links: [admission] }],
  ]);
  expect(markSuccess).toHaveBeenCalledExactlyOnceWith(span);
  expect(markFailure).toHaveBeenCalledExactlyOnceWith(span, 'task.attempt_failed');
});
