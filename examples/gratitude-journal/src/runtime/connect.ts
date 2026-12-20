import {
  createRuntimeProtocolDispatcher,
  parseOperationProtocolRequest,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import {
  connectDedicatedWorker,
  connectMessagePort,
  connectSharedWorkerRuntime,
  serveMessagePort,
} from '@ontahi/runtime-browser';

import {
  journalActivityChannel,
  sqliteEntityChangeChannel,
  sqliteEntityWorkerName,
  sqliteSharedWorkerName,
  type JournalActivity,
} from './activity.js';

import { createJournalHost } from './host.js';
import { journalLocalTopology } from './topology.js';

export const connectJournalRuntime = async (params: URLSearchParams) => {
  if (params.get('storage') === 'sqlite-entities') {
    const worker = new SharedWorker(new URL('./workers/shared.ts', import.meta.url), {
      type: 'module',
      name: sqliteEntityWorkerName,
    });
    const channel = new BroadcastChannel(sqliteEntityChangeChannel);
    let onJournalChanged: (() => void) | undefined;
    let onSummariesChanged: (() => void) | undefined;
    channel.onmessage = ({ data }) => {
      if (data === 'journal') onJournalChanged?.();
      if (data === 'summaries') onSummariesChanged?.();
    };
    const client = connectSharedWorkerRuntime(worker.port, {
      lockName: sqliteEntityWorkerName,
      createWorker: () =>
        new Worker(new URL('./workers/sqlite-entities.ts', import.meta.url), { type: 'module' }),
      onError: error => console.error('No se pudo abrir SQLite para resúmenes.', error),
    });
    window.addEventListener('pagehide', event => {
      if (event.persisted) return;
      client.close();
      channel.close();
    });
    return {
      transport: client.transport,
      durableSummaries: true,
      requestExecutionPlacement: false,
      runtimeActivityTransport: client.transport,
      onJournalChanged: (refresh: () => void) => {
        onJournalChanged = refresh;
      },
      onSummariesChanged: (refresh: () => void) => {
        onSummariesChanged = refresh;
      },
    };
  }
  if (params.get('storage') === 'indexeddb-entities') {
    const controller = new AbortController();
    window.addEventListener('pagehide', event => {
      if (!event.persisted) controller.abort();
    });
    const delay = Number(params.get('delay'));
    const { createEntityJournalHost } = await import('./entity-journal.js');
    const host = await createEntityJournalHost(
      controller.signal,
      Number.isSafeInteger(delay) ? Math.max(0, Math.min(15_000, delay)) : 0,
    );
    return {
      transport: {
        descriptor: { kind: 'in-process' },
        request: host.dispatch,
      } satisfies RuntimeTransport,
      durableSummaries: true,
      requestExecutionPlacement: false,
      onSummariesChanged: host.onSummariesChanged,
    };
  }
  const requestedTransport = params.get('transport');
  const opfs = params.get('storage') === 'sqlite';
  const shared = requestedTransport === 'shared-worker';
  const sqliteWorker =
    opfs && !shared
      ? await connectDedicatedWorker(
          new Worker(new URL('./workers/sqlite.ts', import.meta.url), { type: 'module' }),
        )
      : undefined;
  const activity = shared ? new BroadcastChannel(journalActivityChannel(opfs)) : undefined;
  let latest: JournalActivity | undefined;
  let listener: ((snapshot: JournalActivity) => void) | undefined;
  if (activity) {
    activity.onmessage = ({ data }: MessageEvent<JournalActivity>) => {
      latest = data;
      listener?.(data);
    };
  }
  const tabId = shared && !opfs ? `browser-tab:${crypto.randomUUID()}` : undefined;
  let releasePresence: (() => void) | undefined;
  if (tabId && navigator.locks) {
    const lifetime = new Promise<void>(resolve => {
      releasePresence = resolve;
    });
    await new Promise<void>((resolve, reject) => {
      void navigator.locks
        .request(tabId, () => {
          resolve();
          return lifetime;
        })
        .catch(reject);
    });
  }
  const worker = shared
    ? new SharedWorker(new URL('./workers/shared.ts', import.meta.url), {
        type: 'module',
        name: opfs ? sqliteSharedWorkerName : 'gratitude-journal',
      })
    : undefined;
  const requestExecutionPlacement = shared && !opfs && params.get('placement') === '1';
  worker?.port.postMessage({
    kind: 'journal-demo',
    tabId,
    delayMs: Number(params.get('delay')),
    requestExecutionPlacement,
  });
  const sqlite = params.get('storage') === 'sqlite-memory' && !worker;
  const storageBinding = sqlite
    ? await import('../storage/sqlite.js').then(module => module.openSqliteJournalGraph())
    : undefined;
  const application = worker || sqliteWorker ? undefined : await createJournalHost(storageBinding);
  const channel =
    requestedTransport === 'message-port' && !sqliteWorker ? new MessageChannel() : undefined;
  const stop = channel && application && serveMessagePort(channel.port1, application.dispatch);
  const port = worker?.port ?? channel?.port2;
  const client =
    opfs && worker
      ? connectSharedWorkerRuntime(worker.port, {
          lockName: sqliteSharedWorkerName,
          createWorker: () =>
            new Worker(new URL('./workers/sqlite.ts', import.meta.url), { type: 'module' }),
          onError: error => console.error('No se pudo abrir SQLite compartido.', error),
        })
      : (sqliteWorker ?? (port && connectMessagePort(port)));
  if (client) {
    window.addEventListener('pagehide', event => {
      if (event.persisted) return;
      releasePresence?.();
      client.close();
      stop?.();
      activity?.close();
    });
  }
  const localRuntimeId = `browser-runtime:${crypto.randomUUID()}`;
  const localTabId = `browser-tab:${crypto.randomUUID()}`;
  const localComposition =
    !client && application
      ? journalLocalTopology({
          receiver: application.dispatch,
          instanceId: localRuntimeId,
          sqliteStorage: storageBinding,
        })
      : undefined;
  const localRuntime = await localComposition?.start();
  const transport: RuntimeTransport = client?.transport ?? {
    descriptor: { kind: 'in-process' },
    request: (request, options) => {
      const operation =
        request.family === 'operation' ? parseOperationProtocolRequest(request.body) : undefined;
      return localRuntime && operation?.success && operation.request.kind === 'invoke'
        ? localRuntime.transport.request(request, options)
        : application!.dispatch(request, options);
    },
  };
  const localTopology =
    localComposition && localRuntime && params.get('placement') === '1'
      ? createRuntimeProtocolDispatcher({
          handlers: {
            'runtime.topology': localComposition.inspection({
              authorize: () => true,
              observe: () => ({
                viewerClientId: localTabId,
                instancesByTarget: localRuntime.instances(),
                connections: [
                  { clientId: localTabId, instanceId: localRuntimeId, transport: 'in-process' },
                ],
              }),
            }),
          },
        })
      : undefined;
  const runtimeTopologyTransport = requestExecutionPlacement ? client?.transport : undefined;
  return {
    transport,
    durableSummaries: shared && !opfs,
    requestExecutionPlacement,
    runtimeTopologyTransport: localTopology
      ? ({ request: request => localTopology(request, undefined) } satisfies RuntimeTransport)
      : runtimeTopologyTransport,
    runtimeActivityTransport: worker ? client?.transport : undefined,
    onSharedActivity:
      activity &&
      ((observe: (snapshot: JournalActivity) => void) => {
        listener = observe;
        if (latest) observe(latest);
      }),
  };
};
