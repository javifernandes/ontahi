import { createDiagnosticRuntimeTransportRouter } from '@ontahi/devtools';
import {
  createBrowserApplication,
  createBrowserOperationClient,
  createIndexedDbPersistence,
} from '@ontahi/runtime-browser';

import { entryOn, JournalEntry, journalOperations } from './entities/journal-entry.js';

const redact = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === 'text' || key === 'gratitudes' ? '[privado]' : redact(item),
    ]),
  );
};

export const createLocalJournalRuntime = async () => {
  const application = await createBrowserApplication({
    entities: [{ definition: JournalEntry }],
    storage: createIndexedDbPersistence({ namespace: 'ontahi.gratitude-journal' }),
    bind: ({ graph }) => ({ JournalEntry: journalOperations(graph) }),
  });
  const transport = createDiagnosticRuntimeTransportRouter({
    transports: { browser: application.transport },
    diagnostics: { capturePayloads: true, redact },
  });
  return {
    execute: createBrowserOperationClient(transport),
    read: (date: string) => application.read(entryOn(date), undefined),
    transport,
    consoleEntities: application.model,
  };
};
