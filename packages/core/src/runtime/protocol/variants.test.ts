import { expect, it } from 'vitest';

import {
  parseRuntimeVariantCatalogs,
  runtimeVariantsListRequest,
  runtimeVariantsProtocolFamily,
} from './variants.js';

const base = { id: 'base', label: 'Base' };
const catalog = { operationId: 'TodoList.recommend', defaultVariant: 'base', options: [base] };

it('recognizes only v1 read-only discovery requests', () => {
  expect(runtimeVariantsProtocolFamily.parseRequest(runtimeVariantsListRequest).success).toBe(true);
  expect(
    runtimeVariantsProtocolFamily.parseRequest({ ...runtimeVariantsListRequest, override: 'base' })
      .success,
  ).toBe(false);
});

it('accepts only unambiguous catalogs with a default option', () => {
  const parse = (catalogs: unknown) =>
    parseRuntimeVariantCatalogs({ kind: 'variant-catalogs', catalogs });
  expect(parse([catalog])).toEqual([catalog]);
  expect(parse([])).toEqual([]);
  expect(parse([catalog, catalog])).toBeUndefined();
  expect(parse([{ ...catalog, options: [base, base] }])).toBeUndefined();
  expect(parse([{ ...catalog, defaultVariant: 'missing' }])).toBeUndefined();
  expect(parse([{ ...catalog, options: [{ id: '', label: 'Empty' }] }])).toBeUndefined();
});
