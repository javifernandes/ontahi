import { Context, Effect, Option } from 'effect';

import type { OperationRuntimeContext } from './server/context-types.js';

const OperationExecutionContext = Context.GenericTag<OperationRuntimeContext>(
  '@ontahi/core/OperationExecutionContext',
);

export const currentOperationExecutionContext = Effect.serviceOption(
  OperationExecutionContext,
).pipe(Effect.map(Option.getOrUndefined));

export const withOperationExecutionContext = <A, E, R>(
  execution: Effect.Effect<A, E, R>,
  context: OperationRuntimeContext,
) => Effect.provideService(execution, OperationExecutionContext, context);
