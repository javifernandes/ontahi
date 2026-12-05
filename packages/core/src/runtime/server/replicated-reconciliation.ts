import { Effect } from 'effect';

import { field, graphSchema } from '../../data-graph/index.js';
import type { ReplicatedCollectionAcceptanceRunnerOptions } from '../../model/replication/collection-observer.js';
import type { JsonValue } from '../../value/json.js';

import { defineDomainOperation, defineDomainOperationsForEntity } from './domain-operations.js';
import {
  createReplicatedEntitySourceRunner,
  type ReplicatedEntityCollectionSource,
} from './replicated-entity.js';
import { markRuntimeFailure, markRuntimeSuccess, withRuntimeSpan } from './telemetry.js';

/** Reconciles the accepted inputs for one scoped publication group. */
export const createReplicatedEntityReconciliationOperation = <
  TContext,
  TRecord extends JsonValue,
  TFrontier extends JsonValue,
  TRow extends { readonly id: string },
>(
  entity: {
    readonly name: string;
    readonly replicated: {
      readonly source: ReplicatedEntityCollectionSource<TContext, TRecord, TFrontier, TRow>;
    };
  },
  sources: readonly { readonly context: TContext; readonly observe?: boolean }[],
  options: Omit<ReplicatedCollectionAcceptanceRunnerOptions<TRecord, TFrontier>, 'collectionId'>,
) =>
  defineDomainOperationsForEntity(
    entity,
    {
      reconcile: defineDomainOperation({
        input: graphSchema.object({ observe: field.boolean() }),
        run: ({ observe }) =>
          Effect.promise(() =>
            Promise.allSettled(
              sources.map(({ context, observe: sourceObservation }) => {
                const shouldObserve = observe && sourceObservation !== false;
                return withRuntimeSpan(
                  'ontahi.reconciliation.source',
                  { attributes: { 'ontahi.reconciliation.observe': shouldObserve } },
                  async span => {
                    const startedAt = performance.now();
                    try {
                      const runner = createReplicatedEntitySourceRunner(entity, context, options);
                      const snapshot = !shouldObserve ? await runner.current() : null;
                      const result = shouldObserve
                        ? await runner.run()
                        : {
                            status: snapshot ? ('reused' as const) : ('missing-baseline' as const),
                            snapshot,
                            metrics: null,
                            diagnostics: [],
                          };
                      if (result.status === 'accepted' || result.status === 'reused') {
                        markRuntimeSuccess(span, {
                          'ontahi.reconciliation.outcome': result.status,
                        });
                      } else {
                        markRuntimeFailure(span, result.status);
                      }
                      return { ...result, durationMs: performance.now() - startedAt };
                    } catch (error) {
                      markRuntimeFailure(span, 'source_failed');
                      throw error;
                    }
                  },
                );
              }),
            ),
          ),
      }),
    },
    { exposure: 'server-only', layer: 'ontahi.replication' },
  ).reconcile;
