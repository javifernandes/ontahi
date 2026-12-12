import type { AnyEntityDefinition, InMemoryDataset } from '@ontahi/core';

export type StoragePlacement = 'application' | 'entity';

export type BrowserEntityRegistration = {
  readonly definition: AnyEntityDefinition;
  readonly storage?: { readonly placement: StoragePlacement };
};

export type BrowserSnapshotStorage = {
  load(entities: readonly BrowserEntityRegistration[]): InMemoryDataset | Promise<InMemoryDataset>;
  save(
    entities: readonly BrowserEntityRegistration[],
    dataset: InMemoryDataset,
  ): void | Promise<void>;
};
