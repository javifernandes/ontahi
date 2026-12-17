/// <reference lib="webworker" />

import {
  createRuntimeProtocolDispatcher,
  inProcess,
  RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY,
  topology,
  isRuntimeProtocolError,
  parseOperationProtocolRequest,
  runtimeProtocolError,
  type RuntimeActivityExecution,
  type RuntimeActivitySnapshot,
} from '@ontahi/core/runtime/protocol';
import {
  createIndexedDbTaskStorage,
  createSharedWorkerRuntimeRelay,
  serveMessagePort,
} from '@ontahi/runtime-browser';

import { gratitudeInputs } from '../../entities/gratitude.js';
import { tagInputs } from '../../entities/tag.js';
import {
  journalActivityChannel,
  journalDiagnosticInput,
  sqliteSharedWorkerName,
  type JournalActivity,
} from '../activity.js';
import { createDurableSummaryHost } from '../durable-summary.js';
import { createJournalHost } from '../host.js';

const scope = globalThis as unknown as SharedWorkerGlobalScope;
const sqlite = scope.name === sqliteSharedWorkerName;
const indexedDb = sqlite ? undefined : createJournalHost(undefined, true);
const relay = sqlite ? createSharedWorkerRuntimeRelay() : undefined;
const activity = new BroadcastChannel(journalActivityChannel(sqlite));
const runtimeId = crypto.randomUUID();
let active = 0;
let revision = 0;
const live = new Map<string, RuntimeActivityExecution>();
const recent: RuntimeActivityExecution[] = [];
const journalOperationIds = new Set([
  ...Object.keys(gratitudeInputs).map(name => `Gratitude.${name}`),
  ...Object.keys(tagInputs).map(name => `Tag.${name}`),
]);
const durable = indexedDb
  ? createDurableSummaryHost(
      indexedDb,
      createIndexedDbTaskStorage({ namespace: 'ontahi.gratitude-journal.task-storage' }),
      () => {
        revision += 1;
        publish();
      },
    )
  : undefined;
void durable
  ?.recover()
  .catch(error => console.error('No se pudieron recuperar los resúmenes.', error));
const inspect = createRuntimeProtocolDispatcher({
  handlers: {
    'runtime.activity': async () =>
      ({
        kind: 'activity-snapshot',
        runtimeId,
        ...(durable ? { taskCapabilities: durable.capabilities } : {}),
        executions: [
          ...((await durable?.list()) ?? []).map(run => ({
            id: run.id,
            operationId: 'JournalSummary.generate',
            status: run.status,
            input: run.date ? { date: run.date } : null,
            ...(run.status === 'completed'
              ? { response: { ok: true, value: { id: run.id } } }
              : run.status === 'failed'
                ? {
                    response: {
                      ok: false,
                      message: 'El resumen se puede recuperar al reabrir el diario.',
                    },
                  }
                : {}),
          })),
          ...live.values(),
          ...recent,
        ],
      }) satisfies RuntimeActivitySnapshot,
  },
});

const connectedTabs = new Set<string>();
const startSummary = createRuntimeProtocolDispatcher<{ delayMs: number }>({
  handlers: {
    operation: async (request, { delayMs }) => {
      const input = request.kind === 'invoke' ? request.input : undefined;
      const date = input && typeof input === 'object' && 'date' in input ? input.date : undefined;
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))
        return { kind: 'invocation-result', result: { ok: false, message: 'Invalid date' } };
      try {
        await durable!.recover();
        const value = await durable!.start(date, delayMs);
        return { kind: 'invocation-result', result: { ok: true, value } };
      } catch (error) {
        console.error('No se pudo admitir el resumen del diario.', error);
        return {
          kind: 'invocation-result',
          result: { ok: false, message: 'Could not save the summary checkpoint' },
        };
      }
    },
  },
});
const publish = () =>
  activity.postMessage({
    runtimeId,
    active: active + (durable?.running ?? 0),
    revision,
  } satisfies JournalActivity);

// The single-user Journal opts into this local diagnostics demo per port.
const journalTopology = topology({
  operationIds: [...journalOperationIds],
  defaultTarget: 'journal-worker',
  placements: {},
  targets: {
    'journal-worker': inProcess({
      receiver: async (request, options) => {
        const response = await (await indexedDb!).dispatch(request, options);
        if (
          isRuntimeProtocolError(response) ||
          !request.accepts?.includes(RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY) ||
          (response.body as { result?: { ok?: boolean } } | undefined)?.result?.ok !== true
        )
          return response;
        return {
          ...response,
          metadata: {
            ...response.metadata,
            placement: { observedRuntimeId: `shared-worker:${runtimeId}` },
          },
        };
      },
    }),
  },
});
const placementTopology = indexedDb && journalTopology.start({ authorizePlacement: () => true });

const inspectTopology = createRuntimeProtocolDispatcher<{ enabled: boolean; tabId?: string }>({
  handlers: {
    'runtime.topology': journalTopology.inspection({
      authorize: context => context.enabled,
      observe: async ({ tabId }) => {
        if (navigator.locks) {
          const peers = [...connectedTabs];
          const { held } = await navigator.locks.query();
          const present = new Set(held?.map(lock => lock.name));
          for (const peer of peers) {
            if (!present.has(peer)) connectedTabs.delete(peer);
          }
        }
        const storage = (await indexedDb)?.graphStorage;
        return {
          ...(storage
            ? {
                storages: [storage],
                storageBindings: [
                  {
                    instanceId: `shared-worker:${runtimeId}`,
                    storageId: storage.id,
                    role: 'graph',
                  },
                ],
              }
            : {}),
          viewerClientId: tabId,
          connections: Array.from(connectedTabs, clientId => ({
            clientId,
            instanceId: `shared-worker:${runtimeId}`,
            transport: 'message-port',
          })),
          instancesByTarget: { 'journal-worker': [{ id: `shared-worker:${runtimeId}` }] },
        };
      },
    }),
  },
});

scope.onconnect = ({ ports: [port] }) => {
  let delayMs = 0;
  let placementEnabled = false;
  let tabId: string | undefined;
  relay?.attach(port);
  port.addEventListener('message', ({ data }) => {
    if (data?.kind !== 'journal-demo') return;
    const claimedTab = data.tabId;
    if (
      !tabId &&
      typeof claimedTab === 'string' &&
      /^browser-tab:[0-9a-f-]{36}$/.test(claimedTab)
    ) {
      tabId = claimedTab;
      connectedTabs.add(claimedTab);
    }
    if (Number.isSafeInteger(data.delayMs)) delayMs = Math.max(0, Math.min(15_000, data.delayMs));
    placementEnabled = data.requestExecutionPlacement === true;
  });
  serveMessagePort(
    port,
    async request => {
      if (request.family === 'runtime.topology')
        return inspectTopology(request, { enabled: Boolean(indexedDb) && placementEnabled, tabId });
      if (request.family === 'runtime.activity') return inspect(request, undefined);
      const requestHost = relay?.dispatch ?? (await indexedDb)!.dispatch;
      if (request.family !== 'operation') return requestHost(request);
      const parsed = parseOperationProtocolRequest(request.body);
      if (parsed.success && parsed.request.kind === 'invoke') {
        if (parsed.request.operationId === 'JournalSummary.publish')
          return runtimeProtocolError(
            'dispatch_unavailable',
            'Publication is owned by the Journal runtime.',
            request,
          );
        if (durable && parsed.request.operationId === 'JournalSummary.generate')
          return startSummary(request, { delayMs });
      }
      if (
        !parsed.success ||
        parsed.request.kind !== 'invoke' ||
        !journalOperationIds.has(parsed.request.operationId)
      )
        return requestHost(request);

      const execution = {
        id: crypto.randomUUID(),
        operationId: parsed.request.operationId,
        input: journalDiagnosticInput(parsed.request.input),
      };
      const startedAt = performance.now();
      live.set(execution.id, { ...execution, status: delayMs ? 'waiting' : 'running' });
      active += 1;
      publish();
      let status: 'completed' | 'failed' = 'failed';
      let capturedResponse: RuntimeActivityExecution['response'] = {
        ok: false,
        message: 'Journal Operation failed.',
      };
      try {
        if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
        live.set(execution.id, { ...execution, status: 'running' });
        const response =
          placementEnabled &&
          placementTopology &&
          request.accepts?.includes(RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY)
            ? await (await placementTopology).transport.request(request)
            : await requestHost(request);
        const result = isRuntimeProtocolError(response)
          ? undefined
          : (response.body as { result?: { ok?: boolean; value?: { id?: string } } } | undefined)
              ?.result;
        if (result?.ok === true) {
          status = 'completed';
          capturedResponse = {
            ok: true,
            ...(typeof result.value?.id === 'string' ? { value: { id: result.value.id } } : {}),
          };
        }
        return response;
      } finally {
        live.delete(execution.id);
        recent.unshift({
          ...execution,
          status,
          durationMs: Math.round(performance.now() - startedAt),
          response: capturedResponse,
        });
        if (recent.length > 32) recent.pop();
        active -= 1;
        revision += 1;
        publish();
      }
    },
    () => {
      if (tabId) connectedTabs.delete(tabId);
    },
  );
  publish();
};
