import { expect, it, vi } from 'vitest';

import { createOperationPlacementResolver } from './operation-placement.js';
import type { RuntimeTransport } from './transport.js';

it('resolves an exact Operation to its configured transport without dispatching', () => {
  const request = vi.fn<RuntimeTransport['request']>();
  const local = { request };
  const worker = { request };
  const resolve = createOperationPlacementResolver({
    placements: { 'Submission.submit': 'main', 'Submission.evaluate': 'worker' },
    targets: { main: local, worker },
  });

  expect(resolve('Submission.submit')).toMatchObject({ kind: 'selected', targetId: 'main' });
  const decision = resolve('Submission.evaluate');
  expect(decision).toEqual({
    kind: 'selected',
    operationId: 'Submission.evaluate',
    targetId: 'worker',
    transport: worker,
  });
  if (decision.kind === 'selected') expect(decision.transport).toBe(worker);
  expect(request).not.toHaveBeenCalled();
});

it('rejects unplaced, unavailable and incompatible targets without selecting a fallback', () => {
  const worker = { request: vi.fn<RuntimeTransport['request']>() };
  const resolve = createOperationPlacementResolver({
    placements: { 'Submission.evaluate': 'worker', 'Submission.archive': 'constructor' },
    targets: { worker },
  });

  expect(resolve('toString')).toMatchObject({ kind: 'rejected', reason: 'operation_unplaced' });
  expect(resolve('Submission.archive')).toMatchObject({
    kind: 'rejected',
    reason: 'target_unavailable',
    targetId: 'constructor',
  });
  expect(
    resolve('Submission.evaluate', { checkTarget: () => 'A shared Unit of Work is required.' }),
  ).toMatchObject({
    kind: 'rejected',
    reason: 'incompatible_target',
    message: 'A shared Unit of Work is required.',
    targetId: 'worker',
  });
  expect(worker.request).not.toHaveBeenCalled();
});
