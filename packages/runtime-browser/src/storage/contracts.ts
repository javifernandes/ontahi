import type { AnyEntityDefinition, InMemoryDataset, RelationshipFact } from '@ontahi/core';

export type StoragePlacement = 'application' | 'entity';

export type BrowserEntityRegistration = {
  readonly definition: AnyEntityDefinition;
  readonly storage?: { readonly placement: StoragePlacement };
};

export type BrowserGraphSnapshot = {
  readonly dataset: InMemoryDataset;
  readonly relationships: readonly RelationshipFact[];
};

export type BrowserSnapshotStorage = {
  load(
    entities: readonly BrowserEntityRegistration[],
  ): BrowserGraphSnapshot | Promise<BrowserGraphSnapshot>;
  save(
    entities: readonly BrowserEntityRegistration[],
    snapshot: BrowserGraphSnapshot,
  ): void | Promise<void>;
};
