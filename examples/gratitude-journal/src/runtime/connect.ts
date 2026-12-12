import type { RuntimeTransport } from '@ontahi/core/runtime/protocol';
import {
  connectDedicatedWorker,
  connectMessagePort,
  serveMessagePort,
} from '@ontahi/runtime-browser';

import {
  journalActivityChannel,
  sqliteSharedWorkerName,
  type JournalActivity,
} from './activity.js';
import { createJournalHost } from './host.js';
import { shareSqliteOwner } from './sqlite-owner.js';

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
  const worker = shared
    ? new SharedWorker(new URL('./workers/shared.ts', import.meta.url), {
        type: 'module',
        name: opfs ? sqliteSharedWorkerName : 'gratitude-journal',
      })
    : undefined;
  const stopOwner = opfs && worker ? shareSqliteOwner(worker.port) : undefined;
  worker?.port.postMessage({ kind: 'journal-demo', delayMs: Number(params.get('delay')) });
  const sqlite = params.get('storage') === 'sqlite-memory' && !worker;
  const graphRuntime = sqlite
    ? await import('../storage/sqlite.js').then(module => module.openSqliteJournalGraph())
    : undefined;
  const application = worker || sqliteWorker ? undefined : await createJournalHost(graphRuntime);
  const channel =
    requestedTransport === 'message-port' && !sqliteWorker ? new MessageChannel() : undefined;
  const stop = channel && application && serveMessagePort(channel.port1, application.dispatch);
  const port = worker?.port ?? channel?.port2;
  const client = sqliteWorker ?? (port && connectMessagePort(port));
  if (client) {
    window.addEventListener('pagehide', event => {
      if (event.persisted) return;
      client.close();
      stop?.();
      stopOwner?.();
      activity?.close();
    });
  }
  const transport: RuntimeTransport = client?.transport ?? {
    descriptor: { kind: 'in-process' },
    request: application!.dispatch,
  };
  return {
    transport,
    runtimeActivityTransport: worker ? client?.transport : undefined,
    onSharedActivity:
      activity &&
      ((observe: (snapshot: JournalActivity) => void) => {
        listener = observe;
        if (latest) observe(latest);
      }),
  };
};
