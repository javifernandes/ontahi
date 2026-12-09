import { isRecord } from '../../value/object.js';

import { defineRuntimeProtocolFamily } from './registry.js';

export type RuntimeContextVariantCatalog = {
  readonly operationId: string;
  readonly defaultVariant: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
};

const listRequest = { version: 1, kind: 'list' } as const;
export const runtimeVariantsListRequest = listRequest;

export const runtimeVariantsProtocolFamily = defineRuntimeProtocolFamily({
  name: 'runtime.variants',
  parseRequest: value =>
    isRecord(value) &&
    value.version === 1 &&
    value.kind === 'list' &&
    Object.keys(value).length === 2
      ? { success: true, request: listRequest }
      : {
          success: false,
          error: { code: 'invalid_request', message: 'Expected a v1 variants list request.' },
        },
});

export const parseRuntimeVariantCatalogs = (
  value: unknown,
): readonly RuntimeContextVariantCatalog[] | undefined => {
  if (!isRecord(value) || value.kind !== 'variant-catalogs' || !Array.isArray(value.catalogs))
    return undefined;
  const catalogs: RuntimeContextVariantCatalog[] = [];
  const operationIds = new Set<string>();
  for (const entry of value.catalogs) {
    if (
      !isRecord(entry) ||
      typeof entry.operationId !== 'string' ||
      !entry.operationId.trim() ||
      operationIds.has(entry.operationId) ||
      typeof entry.defaultVariant !== 'string' ||
      !Array.isArray(entry.options)
    )
      return undefined;
    operationIds.add(entry.operationId);
    const options: RuntimeContextVariantCatalog['options'][number][] = [];
    const optionIds = new Set<string>();
    for (const option of entry.options) {
      if (
        !isRecord(option) ||
        typeof option.id !== 'string' ||
        !option.id.trim() ||
        optionIds.has(option.id) ||
        typeof option.label !== 'string' ||
        !option.label.trim()
      )
        return undefined;
      optionIds.add(option.id);
      options.push({ id: option.id, label: option.label });
    }
    if (!options.some(option => option.id === entry.defaultVariant)) return undefined;
    catalogs.push({
      operationId: entry.operationId,
      defaultVariant: entry.defaultVariant,
      options,
    });
  }
  return catalogs;
};
