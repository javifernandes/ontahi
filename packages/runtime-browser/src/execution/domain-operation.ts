import {
  materializeExistingOperationRefs,
  type EntityRefInputResolutionScope,
  type EntityRefInputResolver,
  type ImmediateOperation,
} from '@ontahi/core/runtime/operation-host';
import { Effect, Utils } from 'effect';

import { browserUnitOfWork } from './unit-of-work.js';
const resolverKeys = new WeakMap<EntityRefInputResolver, symbol>();

export const assertBrowserOperation = (
  operation: ImmediateOperation,
  id = '(nested)',
  allowDurable = false,
): void => {
  if (Utils.isGeneratorFunction(operation.run))
    throw new Error(
      `Browser operation ${id} must return an Effect. Wrap the generator in Effect.gen.`,
    );
  if (
    (operation.durable && !allowDurable) ||
    operation.execution ||
    operation.requires ||
    operation.concerns ||
    ('conditions' in operation && operation.conditions) ||
    operation.contracts ||
    operation.cache ||
    operation.effects ||
    operation.onSuccess ||
    operation.output ||
    operation.implementations
  ) {
    throw new Error('The browser pilot supports immediate Effect operations');
  }
};

export const runBrowserDomainOperation = (
  operation: ImmediateOperation,
  input: object,
  defaultResolver: Parameters<typeof materializeExistingOperationRefs>[2],
) =>
  Effect.gen(function* () {
    assertBrowserOperation(operation);
    const parsed = operation.input.safeParse(input);
    if (!parsed.success) {
      return yield* Effect.fail({ reason: 'invalid_input', message: 'Invalid operation input' });
    }
    const unit = yield* browserUnitOfWork;
    const scope: EntityRefInputResolutionScope = {
      resolve: (ref, resolver) => {
        let key = resolverKeys.get(resolver);
        if (!key) {
          key = Symbol('ontahi.browser.refResolver');
          resolverKeys.set(resolver, key);
        }
        return unit.refs.resolve(ref, {
          key,
          load: () => {
            const result = resolver(ref);
            return (
              Effect.isEffect(result) ? Effect.runSync(Effect.cached(result)) : result
            ) as typeof result;
          },
        });
      },
      invalidate: ref => unit.refs.invalidate(ref),
    };
    const materialized = yield* materializeExistingOperationRefs(
      operation.input,
      parsed.data as object,
      defaultResolver,
      scope,
    );
    const result = operation.run(materialized);
    if (!Effect.isEffect(result)) {
      return yield* Effect.die(new Error('Expected an Effect from the browser operation'));
    }
    return yield* result;
  });
