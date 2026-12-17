import { inProcess, topology, type RuntimeTransport } from '@ontahi/core/runtime/protocol';

import { gratitudeInputs } from '../entities/gratitude.js';
import { tagInputs } from '../entities/tag.js';
import { journalIndexedDb } from '../storage/indexed-db.js';

export const journalOperationIds = [
  ...Object.keys(gratitudeInputs).map(name => `Gratitude.${name}`),
  ...Object.keys(tagInputs).map(name => `Tag.${name}`),
];

export const journalLocalTopology = ({
  receiver,
  instanceId,
  sqliteStorage,
}: {
  readonly receiver: RuntimeTransport['request'];
  readonly instanceId: string;
  readonly sqliteStorage?: { readonly kind: 'sqlite' };
}) =>
  topology({
    storages: { 'journal-graph': sqliteStorage ?? journalIndexedDb },
    targets: { 'journal-local': inProcess({ receiver, instanceId }) },
    operationIds: journalOperationIds,
  });

export const journalSharedWorkerTopology = ({
  receiver,
  instanceId,
}: {
  readonly receiver: RuntimeTransport['request'];
  readonly instanceId: string;
}) =>
  topology({
    storages: { 'journal-graph': journalIndexedDb },
    targets: { 'journal-worker': inProcess({ receiver, instanceId }) },
    operationIds: journalOperationIds,
  });
