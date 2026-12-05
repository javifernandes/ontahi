import type { SemanticSelectionPublicInput } from '../../model/entity/ref/input.js';

import {
  runServerDomainOperationRaw,
  type ResolvedDomainOperationDeclaration,
} from './domain-operations.js';
import type { OperationInput } from './operation/requirement-types.js';
import type { OperationFailure, OperationRuntimeError } from './operation/types.js';

type VariantSource<TSource> = {
  readonly revision: string;
  readonly value: TSource;
};

type PublishedVariant<TValue> = {
  readonly sourceRevision: string;
  readonly value: TValue;
};

export type DerivedEntityVariantStorage<TKey, TSource, TValue> = {
  load(key: TKey): Promise<{
    source: VariantSource<TSource> | null;
    published: PublishedVariant<TValue> | null;
  }>;
  /** Atomically publish only if the source still has the supplied revision. */
  publishIfCurrent(key: TKey, candidate: PublishedVariant<TValue>): Promise<boolean>;
};

/**
 * Declare how a persisted Entity variant reads, derives, and publishes its value.
 * Refresh carries the Operation's failure reason through to its result. Derivation Operations
 * map adapter errors, including Resource quota exhaustion, to domain failures at their boundary.
 */
export const defineDerivedEntityVariant = <
  TEntity extends { readonly name: string },
  TKey,
  TSource,
  TInput extends OperationInput,
  TValue,
  TFailure extends OperationFailure,
  TInfraError extends OperationRuntimeError,
>(
  entity: TEntity,
  declaration: {
    readonly storage: DerivedEntityVariantStorage<TKey, TSource, TValue>;
    readonly derive: ResolvedDomainOperationDeclaration<TInput, TValue, TFailure, TInfraError>;
    readonly input: (source: TSource, key: TKey) => SemanticSelectionPublicInput<TInput>;
  },
) => ({
  entity,
  derive: declaration.derive,
  read: async (key: TKey) => {
    const { source, published } = await declaration.storage.load(key);
    return {
      published,
      freshness: !published
        ? ('missing' as const)
        : source?.revision === published.sourceRevision
          ? ('current' as const)
          : ('stale' as const),
    };
  },
  refresh: async (key: TKey) => {
    const { source } = await declaration.storage.load(key);
    if (!source) return { status: 'missing-source' as const };

    const { revision, value } = source;
    const result = await runServerDomainOperationRaw(
      declaration.derive,
      declaration.input(value, key),
    );
    if (!result.success) return { status: 'failed' as const, reason: result.reason };
    if (result.data === undefined)
      return { status: 'failed' as const, reason: 'variant-output-missing' };

    const candidate = { sourceRevision: revision, value: result.data };
    const published = await declaration.storage.publishIfCurrent(key, candidate);
    return published
      ? { status: 'published' as const, published: candidate }
      : { status: 'stale-source' as const };
  },
});
