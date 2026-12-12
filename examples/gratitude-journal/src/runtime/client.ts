import { createRemoteDataGraphRuntime } from '@ontahi/core';
import { createRuntimeProtocolExchange } from '@ontahi/core/runtime/protocol';
import { createDiagnosticRuntimeTransportRouter } from '@ontahi/devtools';
import { createBrowserOperationClient, runBrowserEffect } from '@ontahi/runtime-browser';

import { entryOn, JournalEntry, journalOperationInputs } from '../entities/journal-entry.js';

import { redactJournalPayload } from './activity.js';
import { connectJournalRuntime } from './connect.js';

export const createLocalJournalRuntime = async () => {
  const connection = await connectJournalRuntime(new URLSearchParams(location.search));
  const transport = createDiagnosticRuntimeTransportRouter({
    transports: { browser: connection.transport },
    diagnostics: { capturePayloads: true, redact: redactJournalPayload },
  });
  const exchange = createRuntimeProtocolExchange({ transport });
  const graph = createRemoteDataGraphRuntime({
    transport: body => exchange({ family: 'graph.read', body }),
  });
  return {
    ...connection,
    transport,
    execute: createBrowserOperationClient(transport),
    read: (date: string) => runBrowserEffect(graph.get(entryOn(date), undefined)),
    consoleEntities: [
      {
        definition: JournalEntry,
        domain: Object.fromEntries(
          Object.entries(journalOperationInputs).map(([name, input]) => [
            name,
            { name, id: `JournalEntry.${name}`, entityName: 'JournalEntry', input },
          ]),
        ),
      },
    ],
  };
};
