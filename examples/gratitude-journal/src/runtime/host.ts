import { createBrowserApplicationHost, createIndexedDbStorage } from '@ontahi/runtime-browser';

import { JournalEntry, journalOperations } from '../entities/journal-entry.js';

export const createJournalHost = (
  graphRuntime?: Parameters<typeof createBrowserApplicationHost>[0]['graphRuntime'],
) =>
  createBrowserApplicationHost({
    entities: [{ definition: JournalEntry }],
    ...(graphRuntime
      ? { graphRuntime }
      : { storage: createIndexedDbStorage({ namespace: 'ontahi.gratitude-journal' }) }),
    bind: ({ graph }) => ({ JournalEntry: journalOperations(graph) }),
  });
