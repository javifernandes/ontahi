import { Deferred, Effect, Exit, Fiber, Runtime } from 'effect';

import type { RelationshipCommandResult } from '../../data-graph/relationship-command-result.js';
import type { RelationshipCommandExecutor } from '../relation/command.js';
import {
  DataGraphTransactionUnavailableError,
  isDataGraphTransactionCapability,
  type DataGraphTransactionCapability,
} from '../transaction.js';

import { getConfiguredRuntimeTelemetry } from './config.js';
import { getOperationRuntimeContext, getRequiredOperationRuntimeContext } from './context.js';
import { createOperationFailure, failOperation, forbidOperationFailureRetry } from './failures.js';
import type { LayerConcern, LayerConcernRuntime } from './layer-types.js';
import { OPERATION_CACHE_STORE_RESOURCE_KEY } from './operation/cache.js';
import type { OperationFailure } from './operation/types.js';
import {
  commitMutationSetToCurrentUnitOfWork,
  sealCurrentUnitOfWorkMutationJournal,
  withChildUnitOfWork,
} from './unit-of-work.js';

export const DATA_GRAPH_RUNTIME_RESOURCE_KEY = 'dataGraph.runtime';
export const DATA_GRAPH_RELATIONSHIP_COMMAND_EXECUTOR = Symbol(
  'ontahi.dataGraph.relationshipCommandExecutor',
);
const DATA_GRAPH_TRANSACTION_SCOPE_RESOURCE_KEY = 'dataGraph.transactionScope';
const DATA_GRAPH_POST_COMMIT_WORK_RESOURCE_KEY = 'dataGraph.postCommitWork';

type DataGraphPostCommitWork = () => Promise<void>;

export const deferDataGraphPostCommitWork = (work: DataGraphPostCommitWork): boolean => {
  const queue = getOperationRuntimeContext()?.resources.get(
    DATA_GRAPH_POST_COMMIT_WORK_RESOURCE_KEY,
  ) as DataGraphPostCommitWork[] | undefined;
  if (!queue) return false;
  queue.push(work);
  return true;
};

export type WithDataGraphOptions<TInput, TRuntime> = {
  createRuntime: (runtime: LayerConcernRuntime<TInput>) => TRuntime;
};

export const getCurrentDataGraphRuntime = <TRuntime>(): TRuntime | undefined =>
  getOperationRuntimeContext()?.resources.get(DATA_GRAPH_RUNTIME_RESOURCE_KEY) as
    | TRuntime
    | undefined;

export const hasDataGraphTransactionScope = (): boolean =>
  getOperationRuntimeContext()?.resources.has(DATA_GRAPH_TRANSACTION_SCOPE_RESOURCE_KEY) ?? false;

export const getRequiredDataGraphRuntime = <TRuntime>(): TRuntime => {
  const runtime = getRequiredOperationRuntimeContext().resources.get(
    DATA_GRAPH_RUNTIME_RESOURCE_KEY,
  );

  if (!runtime) {
    throw new Error('Data graph runtime is not configured in the current server context');
  }

  return runtime as TRuntime;
};

export const getRequiredDataGraphRuntimeEffect = <TRuntime>() =>
  Effect.sync(() => getRequiredDataGraphRuntime<TRuntime>());

type DataGraphTransactionError<TRuntime> =
  TRuntime extends DataGraphTransactionCapability<any, infer TError> ? TError : never;

const traceDataGraphTransaction = <TValue, TError, TRequirements>(
  effect: Effect.Effect<TValue, TError, TRequirements>,
): Effect.Effect<TValue, TError, TRequirements> => {
  const telemetry = getConfiguredRuntimeTelemetry();
  if (!telemetry) return effect;

  return Effect.runtime<TRequirements>().pipe(
    Effect.flatMap(runtime =>
      Effect.promise(signal =>
        telemetry.withSpan('ontahi.runtime.transaction', {}, async span => {
          const exit = await Runtime.runPromiseExit(runtime)(effect, { signal });
          if (Exit.isSuccess(exit)) {
            telemetry.markSuccess(span, { 'ontahi.transaction.outcome': 'committed' });
          } else {
            telemetry.markFailure(span, 'transaction_failed');
          }
          return exit;
        }),
      ),
    ),
    Effect.flatten,
  );
};

export const withDataGraphTransaction = <TRuntime, TValue, TError = never, TRequirements = never>(
  effect: Effect.Effect<TValue, TError, TRequirements>,
): Effect.Effect<
  TValue,
  TError | DataGraphTransactionError<TRuntime> | DataGraphTransactionUnavailableError,
  TRequirements
> =>
  Effect.uninterruptibleMask(restore => {
    const runtime = getRequiredDataGraphRuntime<TRuntime>();
    if (!isDataGraphTransactionCapability(runtime)) {
      return Effect.fail(new DataGraphTransactionUnavailableError());
    }

    return Effect.gen(function* () {
      const cancelled = yield* Deferred.make<void>();
      const postCommitWork: DataGraphPostCommitWork[] = [];
      // Cancellation can stop the body. Once it succeeds, commit and handoff run to completion.
      const body = Effect.raceFirst(
        effect,
        Deferred.await(cancelled).pipe(Effect.zipRight(Effect.interrupt)),
      ).pipe(Effect.interruptible);
      const running = yield* Effect.fork(
        traceDataGraphTransaction(
          runtime.transaction(transactionRuntime =>
            withChildUnitOfWork(
              body.pipe(
                Effect.map(value => ({
                  value,
                  mutations: sealCurrentUnitOfWorkMutationJournal(),
                })),
              ),
              {
                isolatedResources: [OPERATION_CACHE_STORE_RESOURCE_KEY],
                resources: [
                  [DATA_GRAPH_RUNTIME_RESOURCE_KEY, transactionRuntime],
                  [DATA_GRAPH_TRANSACTION_SCOPE_RESOURCE_KEY, true],
                  [DATA_GRAPH_POST_COMMIT_WORK_RESOURCE_KEY, postCommitWork],
                ],
              },
            ),
          ),
        ).pipe(
          Effect.flatMap(({ value, mutations }) =>
            Effect.gen(function* () {
              yield* Effect.sync(() => commitMutationSetToCurrentUnitOfWork(mutations));
              const delivery = postCommitWork.length
                ? yield* Effect.forkDaemon(
                    Effect.promise(async () => {
                      for (const work of postCommitWork) await work();
                    }).pipe(Effect.interruptible),
                  )
                : undefined;
              return { value, delivery };
            }),
          ),
        ),
      );

      const { value, delivery } = yield* restore(Fiber.join(running)).pipe(
        Effect.onInterrupt(() =>
          Deferred.succeed(cancelled, undefined).pipe(Effect.zipRight(Fiber.await(running))),
        ),
      );
      if (delivery) yield* restore(Fiber.join(delivery));
      return value;
    });
  }) as Effect.Effect<
    TValue,
    TError | DataGraphTransactionError<TRuntime> | DataGraphTransactionUnavailableError,
    TRequirements
  >;

type AtomicDataGraphExecutionOptions = {
  requireIndependentBoundary?: boolean;
};

export const withAtomicDataGraphExecution = <TInput>(
  options: AtomicDataGraphExecutionOptions = {},
): LayerConcern<TInput, OperationFailure<'execution_unavailable'>> => ({
  run: <TSuccess, TNextError>(
    _runtime: LayerConcernRuntime<TInput>,
    next: Effect.Effect<TSuccess, TNextError>,
  ): Effect.Effect<TSuccess, TNextError | OperationFailure<'execution_unavailable'>> =>
    Effect.suspend(
      (): Effect.Effect<TSuccess, TNextError | OperationFailure<'execution_unavailable'>> => {
        if (
          getRequiredOperationRuntimeContext().resources.has(
            DATA_GRAPH_TRANSACTION_SCOPE_RESOURCE_KEY,
          )
        ) {
          if (options.requireIndependentBoundary) {
            return Effect.fail(
              forbidOperationFailureRetry(
                createOperationFailure(
                  'execution_unavailable',
                  'This retrying atomic Operation requires its own Data Graph transaction boundary.',
                ),
              ),
            );
          }
          return next;
        }

        return withDataGraphTransaction(next).pipe(
          Effect.catchTag('DataGraphTransactionUnavailableError', () =>
            failOperation(
              'execution_unavailable',
              'This Operation requires atomic Data Graph execution, but the current runtime cannot provide it.',
            ),
          ),
        );
      },
    ),
});

export const createContextualRelationshipCommandExecutor = <
  TError = unknown,
  TOptions = undefined,
>(): RelationshipCommandExecutor<TError, TOptions, RelationshipCommandResult> => ({
  runRelationshipCommand: (command, options) =>
    Effect.suspend(() => {
      const runtime =
        getRequiredDataGraphRuntime<Partial<RelationshipCommandExecutor<TError, TOptions>>>();
      if (typeof runtime.runRelationshipCommand !== 'function') {
        throw new Error(
          'The current Data Graph runtime does not support direct Relationship Command execution.',
        );
      }
      return runtime.runRelationshipCommand(command, options);
    }),
  runManyToManyRelationshipCommand: (command, options) =>
    Effect.suspend(() => {
      const runtime =
        getRequiredDataGraphRuntime<Partial<RelationshipCommandExecutor<TError, TOptions>>>();
      if (typeof runtime.runManyToManyRelationshipCommand !== 'function') {
        throw new Error(
          'The current Data Graph runtime does not support many-to-many Relationship Command execution.',
        );
      }
      return runtime.runManyToManyRelationshipCommand(command, options);
    }),
  runOrderedRelationshipCommand: (command, options) =>
    Effect.suspend(() => {
      const runtime =
        getRequiredDataGraphRuntime<Partial<RelationshipCommandExecutor<TError, TOptions>>>();
      if (typeof runtime.runOrderedRelationshipCommand !== 'function') {
        throw new Error(
          'The current Data Graph runtime does not support ordered Relationship Command execution.',
        );
      }
      return runtime.runOrderedRelationshipCommand(command, options);
    }),
});

export const withDataGraph = <TInput = unknown, TRuntime = unknown>({
  createRuntime,
}: WithDataGraphOptions<TInput, TRuntime>): LayerConcern<TInput> => ({
  run: (runtime, next) =>
    Effect.sync(() => {
      if (!runtime.resources.has(DATA_GRAPH_TRANSACTION_SCOPE_RESOURCE_KEY)) {
        runtime.resources.set(DATA_GRAPH_RUNTIME_RESOURCE_KEY, createRuntime(runtime));
      }
    }).pipe(Effect.zipRight(next)),
});
