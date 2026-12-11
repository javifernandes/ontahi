import { Effect } from 'effect';

import type { OperationFailure } from '../server/operation/types.js';

export const createOperationFailure = <
  TReason extends string,
  TExtra extends Record<string, unknown> = Record<string, unknown>,
>(
  reason: TReason,
  message: string,
  extra?: TExtra,
): OperationFailure<TReason, TExtra> => ({
  reason,
  message,
  ...(extra ?? ({} as TExtra)),
});

export const failOperation = <
  TReason extends string,
  TExtra extends Record<string, unknown> = Record<string, unknown>,
>(
  reason: TReason,
  message: string,
  extra?: TExtra,
): Effect.Effect<never, OperationFailure<TReason, TExtra>> =>
  Effect.fail(createOperationFailure(reason, message, extra));
