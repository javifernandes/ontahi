import { Deferred, Effect, Exit, Fiber } from 'effect';
import { describe, expect, it } from 'vitest';

import { deferDataGraphPostCommitWork, withDataGraphTransaction } from './data-graph.js';

import {
  getCurrentDataGraphRuntime,
  getRequiredDataGraphRuntime,
  getRequiredDataGraphRuntimeEffect,
  architecture,
  layer,
  runServerEffect,
  withDataGraph,
} from './index.js';

it('hands off post-commit notification when the caller is interrupted during commit', async () => {
  const makeFixture = Effect.gen(function* () {
    const committing = yield* Deferred.make<void>();
    const finishCommit = yield* Deferred.make<void>();
    const notified = yield* Deferred.make<void>();
    const runtime = {
      transaction: <A, E, R>(work: (runtime: object) => Effect.Effect<A, E, R>) =>
        work({}).pipe(
          Effect.tap(() =>
            Deferred.succeed(committing, undefined).pipe(
              Effect.zipRight(Deferred.await(finishCommit)),
            ),
          ),
        ),
    };
    return { committing, finishCommit, notified, runtime };
  });
  const { committing, finishCommit, notified, runtime } = await Effect.runPromise(makeFixture);
  await runServerEffect(
    Effect.gen(function* () {
      const transaction = withDataGraphTransaction(
        Effect.sync(() => {
          deferDataGraphPostCommitWork(() =>
            Effect.runPromise(Deferred.succeed(notified, undefined)).then(() => {}),
          );
        }),
      );
      const run = yield* Effect.fork(transaction);
      yield* Deferred.await(committing);
      yield* Fiber.interruptFork(run);
      expect(yield* Deferred.isDone(notified)).toBe(false);
      yield* Deferred.succeed(finishCommit, undefined);
      expect(Exit.isInterrupted(yield* Fiber.await(run))).toBe(true);
      yield* Deferred.await(notified);
    }).pipe(Effect.timeout('5 seconds')),
    {
      scope: 'tests.runtime.commit-notification',
      concerns: [withDataGraph({ createRuntime: () => runtime })],
    },
  );
});

describe('server data-graph runtime concern', () => {
  it('returns no runtime when none is configured', () => {
    expect(getCurrentDataGraphRuntime()).toBeUndefined();
  });

  it('throws when the server context exists but no data graph runtime was configured', async () => {
    await expect(
      runServerEffect(
        Effect.sync(() => getRequiredDataGraphRuntime()),
        {
          scope: 'tests.runtime.data-graph',
        },
      ),
    ).rejects.toThrow('Data graph runtime is not configured in the current server context');
  });

  it('exposes the injected runtime through both direct and effect accessors', async () => {
    const runtime = { name: 'graph-runtime' };

    const result = await runServerEffect(
      Effect.gen(function* () {
        return {
          current: getCurrentDataGraphRuntime<typeof runtime>(),
          required: getRequiredDataGraphRuntime<typeof runtime>(),
          requiredEffect: yield* getRequiredDataGraphRuntimeEffect<typeof runtime>(),
        };
      }),
      {
        scope: 'tests.runtime.data-graph',
        concerns: [
          withDataGraph({
            createRuntime: () => runtime,
          }),
        ],
      },
    );

    expect(result).toEqual({
      current: runtime,
      required: runtime,
      requiredEffect: runtime,
    });
  });

  it('builds the runtime from the layer concern input', async () => {
    const result = await runServerEffect(
      Effect.sync(() => getRequiredDataGraphRuntime<{ key: string }>()),
      {
        scope: 'tests.runtime.data-graph',
        concernInput: { tenant: 'bookops' },
        concerns: [
          withDataGraph<{ tenant: string }, { key: string }>({
            createRuntime: runtime => ({
              key: `${runtime.scope}:${runtime.input.tenant}`,
            }),
          }),
        ],
      },
    );

    expect(result).toEqual({
      key: 'tests.runtime.data-graph:bookops',
    });
  });

  it('can inject a graph runtime into layer effects through architecture defaults', async () => {
    architecture({
      layers: {
        features: {
          concerns: [
            withDataGraph<{ tenant: string }, { key: string }>({
              createRuntime: runtime => ({
                key: `${runtime.scope}:${runtime.input.tenant}`,
              }),
            }),
          ],
        },
      },
    });

    try {
      const readRuntime = layer('features.books').effect(
        'readRuntime',
        (input: { tenant: string }) =>
          Effect.sync(() => ({
            input,
            runtime: getRequiredDataGraphRuntime<{ key: string }>(),
          })),
      );

      await expect(readRuntime({ tenant: 'bookops' })).resolves.toEqual({
        input: { tenant: 'bookops' },
        runtime: {
          key: 'features.books.readRuntime:bookops',
        },
      });
    } finally {
      architecture({});
    }
  });

  it('implicitly injects the configured architecture graph into every layer', async () => {
    const graph = {
      withRuntime: () =>
        withDataGraph<{ tenant: string }, { key: string }>({
          createRuntime: runtime => ({
            key: `${runtime.scope}:${runtime.input.tenant}`,
          }),
        }),
    };

    architecture({ graph });

    try {
      const readRuntime = layer('features.books').effect(
        'readRuntime',
        (input: { tenant: string }) =>
          Effect.sync(() => getRequiredDataGraphRuntime<{ key: string }>()),
      );

      await expect(readRuntime({ tenant: 'bookops' })).resolves.toEqual({
        key: 'features.books.readRuntime:bookops',
      });
    } finally {
      architecture({});
    }
  });

  it('can inject a graph runtime into direct server effects through architecture defaults', async () => {
    architecture({
      layers: {
        tests: {
          concerns: [
            withDataGraph<unknown, { name: string }>({
              createRuntime: runtime => ({
                name: runtime.scope,
              }),
            }),
          ],
        },
      },
    });

    try {
      const result = await runServerEffect(
        Effect.sync(() => getRequiredDataGraphRuntime<{ name: string }>()),
        {
          scope: 'tests.runtime.data-graph.direct',
        },
      );

      expect(result).toEqual({
        name: 'tests.runtime.data-graph.direct',
      });
    } finally {
      architecture({});
    }
  });
});
