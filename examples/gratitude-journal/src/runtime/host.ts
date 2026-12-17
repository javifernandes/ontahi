import { createBrowserApplicationHost } from '@ontahi/runtime-browser';

import { gratitudeOperations } from '../entities/gratitude.js';
import { JournalSummary, summaryOperations } from '../entities/summary.js';
import { tagOperations } from '../entities/tag.js';
import { createJournalIndexedDbStorage } from '../storage/indexed-db.js';
import { journalEntities } from '../storage/journal-model.js';

export const createJournalHost = async (
  binding?: {
    readonly graphRuntime: NonNullable<
      Parameters<typeof createBrowserApplicationHost>[0]['graphRuntime']
    >;
    readonly kind: 'sqlite';
  },
  durableSummary = false,
) => {
  const host = await createBrowserApplicationHost({
    entities: durableSummary
      ? [...journalEntities, { definition: JournalSummary }]
      : journalEntities,
    ...(binding
      ? { graphRuntime: binding.graphRuntime }
      : { storage: createJournalIndexedDbStorage() }),
    bind: ({ graph }) => ({
      Gratitude: gratitudeOperations(graph),
      Tag: tagOperations(graph),
      ...(durableSummary ? { JournalSummary: summaryOperations(graph) } : {}),
    }),
  });
  const storage = { id: 'journal-graph', kind: binding?.kind ?? 'indexeddb' };
  return {
    ...host,
    observeGraphStorage: (instanceId: string) => ({
      storages: [storage],
      storageBindings: [{ instanceId, storageId: storage.id, role: 'graph' as const }],
    }),
  };
};
