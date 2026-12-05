import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { createInMemoryDataGraphStorage, field, graphSchema } from '../../data-graph/index.js';

import { defineDerivedEntityVariant } from './derived-entity-variant.js';
import { defineDomainOperation, defineDomainOperationsForEntity } from './domain-operations.js';
import { createOperationFailure } from './failures.js';
import { withServiceResourceAttempt } from './service/resource-attempt.js';
import {
  ResourceQuota,
  ServiceResourceQuotaExhaustedError,
  withServiceResourceQuota,
} from './service/resource-quota.js';

describe('declared Entity variant', () => {
  it('uses the declared Operation and the captured revision for guarded publication', async () => {
    const owner = { name: 'VariantProofItem' };
    const translate = vi.fn((body: string, locale: string) => ({ body: `${locale}:${body}` }));
    const { derive } = defineDomainOperationsForEntity(
      owner,
      {
        derive: defineDomainOperation({
          input: graphSchema.object({ body: field.string(), locale: field.string() }),
          run: ({ body, locale }) => Effect.sync(() => translate(body, locale)),
        }),
      },
      { exposure: 'server-only', layer: 'tests.variants' },
    );
    const source = { revision: 'r1', value: 'Original' };
    const previous = { sourceRevision: 'r0', value: { body: 'previous' } };
    const load = vi.fn(async (_locale: string) => ({
      source: source as typeof source | null,
      published: previous as typeof previous | null,
    }));
    const publishIfCurrent = vi.fn(async (_locale: string, _candidate: typeof previous) => false);
    const variant = defineDerivedEntityVariant(owner, {
      derive,
      input: (body: string, locale: string) => ({ body, locale }),
      storage: { load, publishIfCurrent },
    });

    load.mockResolvedValueOnce({ source, published: null });
    await expect(variant.read('en')).resolves.toEqual({ freshness: 'missing', published: null });
    const current = { ...previous, sourceRevision: source.revision };
    load.mockResolvedValueOnce({ source, published: current });
    await expect(variant.read('en')).resolves.toEqual({ freshness: 'current', published: current });

    load.mockResolvedValueOnce({ source: null, published: previous });
    await expect(variant.refresh('en')).resolves.toEqual({ status: 'missing-source' });
    expect(translate).not.toHaveBeenCalled();
    expect(publishIfCurrent).not.toHaveBeenCalled();

    await expect(variant.read('en')).resolves.toEqual({ freshness: 'stale', published: previous });
    translate.mockImplementationOnce((body, locale) => {
      source.revision = 'r2';
      return { body: `${locale}:${body}` };
    });
    await expect(variant.refresh('en')).resolves.toEqual({ status: 'stale-source' });
    expect(publishIfCurrent).toHaveBeenLastCalledWith('en', {
      sourceRevision: 'r1',
      value: { body: 'en:Original' },
    });

    publishIfCurrent.mockResolvedValueOnce(true);
    await expect(variant.refresh('en')).resolves.toEqual({
      status: 'published',
      published: { sourceRevision: 'r2', value: { body: 'en:Original' } },
    });
  });

  it('preserves publication when the Operation fails or returns no output', async () => {
    const owner = { name: 'VariantFailureProofItem' };
    const resourceId = 'translation';
    const subjectId = 'workspace';
    const provider = vi.fn(async () => 'Translated');
    const quotaStorage = createInMemoryDataGraphStorage({
      entities: [ResourceQuota],
      dataset: {
        ResourceQuota: [{ id: 'empty-quota', resourceId, subjectId, remaining: 0 }],
      },
    });
    const { derive } = defineDomainOperationsForEntity(
      owner,
      {
        derive: defineDomainOperation({
          input: graphSchema.object({ locale: field.string() }),
          run: ({ locale }) =>
            Effect.gen(function* () {
              if (locale !== 'en') return undefined;
              return yield* Effect.tryPromise({
                try: () => withServiceResourceAttempt({ resourceId }, provider),
                catch: error =>
                  error instanceof ServiceResourceQuotaExhaustedError
                    ? createOperationFailure(error.code, error.message)
                    : createOperationFailure('translation_failed', 'Translation failed.'),
              });
            }),
        }),
      },
      { exposure: 'server-only', layer: 'tests.variants' },
    );
    const source = { revision: 'r2', value: 'Original' };
    const previous = { sourceRevision: 'r1', value: 'Previous translation' };
    const publishIfCurrent = vi.fn(async () => true);
    const variant = defineDerivedEntityVariant(owner, {
      derive,
      input: (_body: string, locale: string) => ({ locale }),
      storage: { load: async () => ({ source, published: previous }), publishIfCurrent },
    });

    await expect(
      withServiceResourceQuota({ storage: quotaStorage, resourceId, subjectId }, () =>
        variant.refresh('en'),
      ),
    ).resolves.toEqual({
      status: 'failed',
      reason: 'service_resource_quota_exhausted',
    });
    expect(provider).not.toHaveBeenCalled();
    await expect(variant.refresh('fr')).resolves.toEqual({
      status: 'failed',
      reason: 'variant-output-missing',
    });
    expect(publishIfCurrent).not.toHaveBeenCalled();
    await expect(variant.read('en')).resolves.toEqual({ freshness: 'stale', published: previous });
  });
});
