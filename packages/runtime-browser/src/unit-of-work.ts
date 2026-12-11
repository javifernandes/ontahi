import { Effect, FiberRef } from 'effect';

import { resolveUnitOfWork, type UnitOfWork } from '@ontahi/core/runtime/operation-host';

const currentUnitOfWork = FiberRef.unsafeMake<UnitOfWork | undefined>(undefined);

export const browserUnitOfWork = FiberRef.get(currentUnitOfWork).pipe(
  Effect.flatMap(scope =>
    scope ? Effect.succeed(scope) : Effect.die(new Error('Browser UnitOfWork is unavailable')),
  ),
);

export const withBrowserUnitOfWork = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => Effect.locally(effect, currentUnitOfWork, resolveUnitOfWork(new Map())));
