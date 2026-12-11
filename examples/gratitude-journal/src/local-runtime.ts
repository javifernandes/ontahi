import { createOntahiDiagnostics, instrumentRuntimeTransport } from '@ontahi/devtools';
import {
  browserUnitOfWork,
  createBrowserApplication,
  createBrowserOperationClient,
  createIndexedDbPersistence,
  createLocalStoragePersistence,
} from '@ontahi/runtime-browser';
import { query, createEntityRef } from '@ontahi/core';
import { createJournal, JournalEntry } from './journal.js';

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

export const createLocalJournalRuntime = async (date: string) => {
  const namespace = 'ontahi.gratitude-journal';
  const entities = [{ definition: JournalEntry }];
  const application = await createBrowserApplication({
    entities,
    storage: createIndexedDbPersistence({
      namespace,
      initialData: () => {
        const legacy = localStorage.getItem('ontahi.gratitude-journal.v1');
        return createLocalStoragePersistence({
          namespace,
          ...(legacy === null ? {} : { initialData: { JournalEntry: JSON.parse(legacy) } }),
        }).load(entities);
      },
    }),
    bind: ({ graph, runNested }) => {
      const { write, append, inspect } = createJournal(
        date,
        browserUnitOfWork,
        (_name, operation, input) => runNested(operation, input),
        graph,
      );
      return { JournalEntry: { writeEntry: write, appendGratitude: append, inspect } };
    },
  });
  const diagnostics = createOntahiDiagnostics({ capturePayloads: true, redact });
  const transport = instrumentRuntimeTransport({
    id: 'journal-browser',
    kind: 'in-process',
    diagnostics,
    transport: application.transport,
  });
  return {
    execute: createBrowserOperationClient(transport),
    ref: createEntityRef(JournalEntry, { id: date }),
    read: () =>
      application.graph.get(
        query(JournalEntry).where(row => row.id.eq(date)),
        undefined,
      ),
    transport,
    diagnostics,
    consoleEntities: application.model,
  };
};
