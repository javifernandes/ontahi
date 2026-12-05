import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { field, graphSchema } from '../../data-graph/index.js';

import { defineDerivedEntityVariant } from './derived-entity-variant.js';
import { defineDomainOperation, defineDomainOperationsForEntity } from './domain-operations.js';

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
      published: previous,
    }));
    const publishIfCurrent = vi.fn(async (_locale: string, _candidate: typeof previous) => false);
    const variant = defineDerivedEntityVariant(owner, {
      derive,
      input: (body: string, locale: string) => ({ body, locale }),
      storage: { load, publishIfCurrent },
    });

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
});
