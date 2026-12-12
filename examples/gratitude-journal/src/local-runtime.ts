import { toGraphReadRequest } from '@ontahi/core';
import { createRuntimeProtocolExchange } from '@ontahi/core/runtime/protocol';
import { createDiagnosticRuntimeTransportRouter } from '@ontahi/devtools';
import {
  connectMessagePort,
  createBrowserApplicationHost,
  createBrowserOperationClient,
  createIndexedDbPersistence,
  serveMessagePort,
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
  const application = await createBrowserApplicationHost({
    entities: [{ definition: JournalEntry }],
    storage: createIndexedDbPersistence({ namespace: 'ontahi.gratitude-journal' }),
    bind: ({ graph }) => ({ JournalEntry: journalOperations(graph) }),
  });
  const channel =
    new URLSearchParams(location.search).get('transport') === 'message-port'
      ? new MessageChannel()
      : undefined;
  const stop = channel && serveMessagePort(channel.port1, application.dispatch);
  const client = channel && connectMessagePort(channel.port2);
  if (client) {
    window.addEventListener('pagehide', event => {
      if (event.persisted) return;
      client.close();
      stop?.();
    });
  }
  const transport = createDiagnosticRuntimeTransportRouter({
    transports: {
      browser: client?.transport ?? {
        descriptor: { kind: 'in-process' },
        request: application.dispatch,
      },
    },
    diagnostics: { capturePayloads: true, redact },
  });
  const exchange = createRuntimeProtocolExchange({ transport });
  return {
    execute: createBrowserOperationClient(transport),
    read: async (date: string) => {
      const response = (await exchange({
        family: 'graph.read',
        body: toGraphReadRequest(entryOn(date), 'get'),
      })) as {
        kind?: string;
        value?: {
          id: string;
          date: string;
          gratitudes: string[];
        } | null;
      };
      if (response.kind !== 'graph-read-result' || response.value === undefined)
        throw new Error('Journal read failed');
      return response.value;
    },
    transport,
    consoleEntities: application.model,
  };
};
