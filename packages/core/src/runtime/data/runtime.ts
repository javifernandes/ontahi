import type { GraphCommandSpec } from '../../model/command/command.js';
import type { QueryOrView } from '../../model/query/query.js';

export interface DataGraphRuntime<TError = never, TOptions = undefined> {
  get<TParams, TResult>(
    queryOrView: QueryOrView<TParams, TResult>,
    params: TParams,
    options?: TOptions,
  ): import('effect').Effect.Effect<TResult | null, TError>;
  run<TParams, TResult>(
    queryOrView: QueryOrView<TParams, TResult>,
    params: TParams,
    options?: TOptions,
  ): import('effect').Effect.Effect<TResult[], TError>;
  stream<TParams, TResult>(
    queryOrView: QueryOrView<TParams, TResult>,
    params: TParams,
    options?: TOptions,
  ): import('effect').Stream.Stream<TResult, TError>;
}

export interface DataGraphObservationRuntime<TError = never, TOptions = undefined> {
  /** Emits complete current results across changes; `stream` yields rows from one execution. */
  observe<TParams, TResult>(
    queryOrView: QueryOrView<TParams, TResult>,
    params: TParams,
    options?: TOptions,
  ): import('effect').Stream.Stream<TResult[], TError>;
}

export interface DataGraphExecutionRuntime<
  TReadError = never,
  TReadOptions = undefined,
  TCommandOptions = TReadOptions,
  TCommandError = TReadError,
> extends DataGraphRuntime<TReadError, TReadOptions> {
  count<TParams, TResult>(
    queryOrView: QueryOrView<TParams, TResult>,
    params: TParams,
    options?: TReadOptions,
  ): import('effect').Effect.Effect<number, TReadError>;
  runCommand<TResult = void>(
    command: GraphCommandSpec<any, any, TResult>,
    options?: TCommandOptions,
  ): import('effect').Effect.Effect<TResult, TCommandError>;
  runGuardedUpdate?<TResult = void>(
    command: GraphCommandSpec<any, any, TResult>,
    options?: TCommandOptions,
  ): import('effect').Effect.Effect<TResult, TCommandError>;
}
