import { toGraphReadRequest } from '@ontahi/core';
import { createRuntimeProtocolExchange } from '@ontahi/core/runtime/protocol';
import { createDiagnosticRuntimeTransportRouter } from '@ontahi/devtools';
import {
  connectMessagePort,
  createBrowserOperationClient,
  serveMessagePort,
} from '@ontahi/runtime-browser';

import { openSqliteJournalWorker } from './sqlite-worker-client.js';

import { entryOn, JournalEntry, journalOperationInputs } from './entities/journal-entry.js';
import {
  createJournalHost,
  journalActivityChannel,
  redactJournalPayload,
  type JournalActivity,
} from './journal-host.js';

export const createLocalJournalRuntime = async () => {
  const params = new URLSearchParams(location.search);
  const sqliteWorker =
    params.get('storage') === 'sqlite' ? await openSqliteJournalWorker() : undefined;
  const mode = sqliteWorker ? undefined : params.get('transport');
  const activity =
    mode === 'shared-worker' ? new BroadcastChannel(journalActivityChannel) : undefined;
  let latest: JournalActivity | undefined;
  let listener: ((snapshot: JournalActivity) => void) | undefined;
  if (activity) {
    activity.onmessage = ({ data }: MessageEvent<JournalActivity>) => {
      latest = data;
      listener?.(data);
    };
  }
  const worker =
    mode === 'shared-worker'
      ? new SharedWorker(new URL('./journal.shared-worker.ts', import.meta.url), {
          type: 'module',
          name: 'gratitude-journal',
        })
      : undefined;
  worker?.port.postMessage({ kind: 'journal-demo', delayMs: Number(params.get('delay')) });
  const sqlite = params.get('storage') === 'sqlite-memory' && !worker;
  const graphRuntime = sqlite
    ? await import('./sqlite-runtime.js').then(module => module.openSqliteJournalGraph())
    : undefined;
  const application = worker || sqliteWorker ? undefined : await createJournalHost(graphRuntime);
  const channel = mode === 'message-port' ? new MessageChannel() : undefined;
  const stop = channel && application && serveMessagePort(channel.port1, application.dispatch);
  const port = sqliteWorker?.port ?? worker?.port ?? channel?.port2;
  const client = port && connectMessagePort(port);
  if (client) {
    window.addEventListener('pagehide', event => {
      if (event.persisted) return;
      client.close();
      stop?.();
      sqliteWorker?.close();
      activity?.close();
    });
  }
  const transport = createDiagnosticRuntimeTransportRouter({
    transports: {
      browser: client?.transport ?? {
        descriptor: { kind: 'in-process' },
        request: application!.dispatch,
      },
    },
    diagnostics: { capturePayloads: true, redact: redactJournalPayload },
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
    runtimeActivityTransport: worker ? client?.transport : undefined,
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
    onSharedActivity:
      activity &&
      ((observe: (snapshot: JournalActivity) => void) => {
        listener = observe;
        if (latest) observe(latest);
      }),
  };
};
