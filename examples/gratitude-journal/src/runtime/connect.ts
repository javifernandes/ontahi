import {
  createRuntimeProtocolDispatcher,
  createRuntimeTopologyHandler,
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
  sqliteSharedWorkerName,
  type JournalActivity,
} from './activity.js';
import { gratitudeInputs } from '../entities/gratitude.js';
import { tagInputs } from '../entities/tag.js';

import { createJournalHost } from './host.js';

export const connectJournalRuntime = async (params: URLSearchParams) => {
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
  const graphRuntime = sqlite
    ? await import('../storage/sqlite.js').then(module => module.openSqliteJournalGraph())
    : undefined;
  const application =
    worker || sqliteWorker
      ? undefined
      : await createJournalHost(graphRuntime ? { graphRuntime, kind: 'sqlite' } : undefined);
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
  const transport: RuntimeTransport = client?.transport ?? {
    descriptor: { kind: 'in-process' },
    request: application!.dispatch,
  };
  const inspectLocal = !client && params.get('placement') === '1' ? application : undefined;
  const runtimeTopologyTransport = requestExecutionPlacement ? client?.transport : undefined;
  const localTopology = inspectLocal
    ? createRuntimeProtocolDispatcher({
        handlers: {
          'runtime.topology': createRuntimeTopologyHandler({
            authorize: () => true,
            inspect: () => ({
              kind: 'topology-snapshot',
              viewerClientId: localTabId,
              storages: [inspectLocal.graphStorage],
              storageBindings: [
                {
                  instanceId: localRuntimeId,
                  storageId: inspectLocal.graphStorage.id,
                  role: 'graph',
                },
              ],
              targets: [
                {
                  id: 'journal-local',
                  instances: [{ id: localRuntimeId }],
                  operations: [
                    ...Object.keys(gratitudeInputs).map(name => ({
                      id: `Gratitude.${name}`,
                      source: 'default' as const,
                    })),
                    ...Object.keys(tagInputs).map(name => ({
                      id: `Tag.${name}`,
                      source: 'default' as const,
                    })),
                  ],
                },
              ],
              connections: [
                { clientId: localTabId, instanceId: localRuntimeId, transport: 'in-process' },
              ],
            }),
          }),
        },
      })
    : undefined;
  const localRuntimeId = inspectLocal ? `browser-runtime:${crypto.randomUUID()}` : '';
  const localTabId = inspectLocal ? `browser-tab:${crypto.randomUUID()}` : '';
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
