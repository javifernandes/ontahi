import { createBrowserApplicationHost } from '@ontahi/runtime-browser';

import { gratitudeOperations } from '../entities/gratitude.js';
import { JournalSummary, summaryOperations } from '../entities/summary.js';
import { tagOperations } from '../entities/tag.js';
import { journalIndexedDb } from '../storage/indexed-db.js';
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
    ...(binding ? { graphRuntime: binding.graphRuntime } : { storage: journalIndexedDb.open() }),
    bind: ({ graph }) => ({
      Gratitude: gratitudeOperations(graph),
      Tag: tagOperations(graph),
      ...(durableSummary ? { JournalSummary: summaryOperations(graph) } : {}),
    }),
  });
  return host;
};
