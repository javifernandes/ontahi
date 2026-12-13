import { createBrowserApplicationHost } from '@ontahi/runtime-browser';

import { gratitudeOperations } from '../entities/gratitude.js';
import { JournalSummary, summaryOperations } from '../entities/summary.js';
import { tagOperations } from '../entities/tag.js';
import { createJournalIndexedDbStorage } from '../storage/indexed-db.js';
import { journalEntities } from '../storage/journal-model.js';

export const createJournalHost = (
  graphRuntime?: Parameters<typeof createBrowserApplicationHost>[0]['graphRuntime'],
  durableSummary = false,
) =>
  createBrowserApplicationHost({
    entities: durableSummary
      ? [...journalEntities, { definition: JournalSummary }]
      : journalEntities,
    ...(graphRuntime ? { graphRuntime } : { storage: createJournalIndexedDbStorage() }),
    bind: ({ graph }) => ({
      Gratitude: gratitudeOperations(graph),
      Tag: tagOperations(graph),
      ...(durableSummary ? { JournalSummary: summaryOperations(graph) } : {}),
    }),
  });
