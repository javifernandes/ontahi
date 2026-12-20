import { Effect } from 'effect';
import { expect, it, vi } from 'vitest';

import { IndexedDbGraphConflict, retryIndexedDbGraphConflict } from './indexed-db-entity-graph.js';

it('retries snapshot conflicts without retrying unrelated failures', async () => {
  const attempt = vi
    .fn()
    .mockReturnValueOnce(Effect.fail(new IndexedDbGraphConflict()))
    .mockReturnValueOnce(Effect.succeed('published'));
  await expect(
    Effect.runPromise(retryIndexedDbGraphConflict(Effect.suspend(attempt))),
  ).resolves.toBe('published');
  expect(attempt).toHaveBeenCalledTimes(2);

  const error = new Error('Invalid publication');
  const rejected = vi.fn(() => Effect.fail(error));
  const result = await Effect.runPromise(
    Effect.either(retryIndexedDbGraphConflict(Effect.suspend(rejected))),
  );
  expect(result).toMatchObject({ _tag: 'Left', left: error });
  expect(rejected).toHaveBeenCalledOnce();
});
