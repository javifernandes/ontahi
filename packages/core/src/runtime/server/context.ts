import { AsyncLocalStorage } from 'node:async_hooks';

import { isPlainObject } from '@ontahi/core/value/object';
import { Effect, Scheduler } from 'effect';

import { withOperationExecutionContext } from '../operation-execution-context.js';

import {
  createContextResourceApi,
  getOrCreateContextResource,
  type ServerContextResourceApi,
} from './context-resources.js';
import type { OperationExecutionAttempt, OperationRuntimeContext } from './context-types.js';

export const operationRuntimeContextStorage = new AsyncLocalStorage<OperationRuntimeContext>();

export const runWithServerOperationContext = <A, E, R, T>(
  context: OperationRuntimeContext,
  execution: Effect.Effect<A, E, R>,
  run: (effect: Effect.Effect<A, E, R>) => T,
): T => {
  const scheduler: Scheduler.Scheduler = {
    shouldYield: fiber => Scheduler.defaultScheduler.shouldYield(fiber),
    // A fiber can be woken by another run. Restore the scope that owns its work.
    scheduleTask: (task, priority, fiber) =>
      Scheduler.defaultScheduler.scheduleTask(
        () => operationRuntimeContextStorage.run(context, task),
        priority,
        fiber,
      ),
  };
  return operationRuntimeContextStorage.run(context, () =>
    run(withOperationExecutionContext(execution, context).pipe(Effect.withScheduler(scheduler))),
  );
};

export const getOperationRuntimeContext = (): OperationRuntimeContext | undefined =>
  operationRuntimeContextStorage.getStore();

export const getRequiredOperationRuntimeContext = (): OperationRuntimeContext => {
  const context = getOperationRuntimeContext();

  if (!context) {
    throw new Error('Operation runtime context is not available');
  }

  return context;
};

export const getCurrentOperationExecutionAttempt = (): OperationExecutionAttempt | undefined =>
  getOperationRuntimeContext()?.attempt;

let fallbackOperationAttemptSequence = 0;

export const startOperationExecutionAttempt = (
  context: OperationRuntimeContext,
  ordinal: number,
): OperationExecutionAttempt => {
  const attempt = {
    attemptId:
      globalThis.crypto?.randomUUID?.() ??
      `ontahi-operation-attempt-${Date.now()}-${(fallbackOperationAttemptSequence += 1)}`,
    ordinal,
  };
  context.attempt = attempt;
  return attempt;
};

export const selectOperationImplementation = (
  context: OperationRuntimeContext,
  implementation: { readonly id: string; readonly kind?: string },
): void => {
  if (!context.attempt) return;
  context.attempt = { ...context.attempt, implementation };
};

export const markOperationRetryExhausted = (
  context: OperationRuntimeContext,
  maxAttempts: number,
  failureReason: string,
): void => {
  if (!context.attempt) return;
  context.attempt = {
    ...context.attempt,
    terminal: { kind: 'retry-exhausted', maxAttempts, failureReason },
  };
};

export const getOrCreateServerContextResource = <TValue>(
  key: string,
  factory: () => Promise<TValue> | TValue,
): Promise<TValue> =>
  getOrCreateContextResource(getRequiredOperationRuntimeContext().resources, key, factory);

export const memoizeInServerContext =
  <TInput, TOutput>(options: {
    namespace: string;
    key: (input: TInput) => string;
    run: (input: TInput) => Promise<TOutput> | TOutput;
  }) =>
  (input: TInput): Promise<TOutput> =>
    getOrCreateServerContextResource(`${options.namespace}:${options.key(input)}`, () =>
      options.run(input),
    );

export const getServerContextResources = (): ServerContextResourceApi =>
  createContextResourceApi(getRequiredOperationRuntimeContext().resources);

export const serverContext = {
  current: getOperationRuntimeContext,
  currentOperation: getOperationRuntimeContext,
  required: getRequiredOperationRuntimeContext,
  requiredOperation: getRequiredOperationRuntimeContext,
  run: <TValue>(context: OperationRuntimeContext, fn: () => TValue): TValue =>
    operationRuntimeContextStorage.run(context, fn),
  resources: {
    api: getServerContextResources,
    getOrCreate: getOrCreateServerContextResource,
    memoize: memoizeInServerContext,
  },
};

export const toContextRecord = (value: object | undefined): Record<string, unknown> | undefined => {
  if (!value) {
    return undefined;
  }

  return { ...(value as Record<string, unknown>) };
};

export const deriveArgsInputRecord = (
  args: readonly unknown[],
): Record<string, unknown> | undefined => {
  if (args.length === 0) {
    return undefined;
  }

  if (args.length === 1 && isPlainObject(args[0])) {
    return { ...(args[0] as Record<string, unknown>) };
  }

  return { args: [...args] };
};
