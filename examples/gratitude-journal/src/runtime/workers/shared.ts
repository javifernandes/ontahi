/// <reference lib="webworker" />

import {
  createRuntimeProtocolDispatcher,
  isRuntimeProtocolError,
  parseOperationProtocolRequest,
  type RuntimeActivityExecution,
  type RuntimeActivitySnapshot,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import { connectMessagePort, serveMessagePort } from '@ontahi/runtime-browser';

import { gratitudeInputs } from '../../entities/gratitude.js';
import { tagInputs } from '../../entities/tag.js';
import {
  journalActivityChannel,
  journalDiagnosticInput,
  sqliteSharedWorkerName,
  type JournalActivity,
} from '../activity.js';
import { createJournalHost } from '../host.js';

const scope = globalThis as unknown as SharedWorkerGlobalScope;
const sqlite = scope.name === sqliteSharedWorkerName;
const indexedDb = sqlite ? undefined : createJournalHost();
let owner: MessagePort | undefined;
let connectOwner: (request: RuntimeTransport['request']) => void;
const waitForOwner = () =>
  new Promise<RuntimeTransport['request']>(resolve => {
    connectOwner = resolve;
  });
let requestOwner = waitForOwner();

const attachOwner = (port: MessagePort) => {
  const { transport } = connectMessagePort(port);
  owner = port;
  connectOwner(transport.request);
  requestOwner = Promise.resolve(transport.request);
  const release = () => {
    if (owner !== port) return;
    owner = undefined;
    requestOwner = waitForOwner();
  };
  port.addEventListener('close', release, { once: true });
  port.addEventListener('message', ({ data, ports }) => {
    if (sqlite && data?.kind === 'journal-sqlite-owner' && ports.length === 1) {
      attachOwner(ports[0]);
    }
    if (data?.kind === 'disconnect') release();
  });
};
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
const inspect = createRuntimeProtocolDispatcher({
  handlers: {
    'runtime.activity': () =>
      ({
        kind: 'activity-snapshot',
        runtimeId,
        executions: [...live.values(), ...recent],
      }) satisfies RuntimeActivitySnapshot,
  },
});

const publish = () =>
  activity.postMessage({ runtimeId, active, revision } satisfies JournalActivity);

scope.onconnect = ({ ports: [port] }) => {
  let delayMs = 0;
  port.addEventListener('message', ({ data, ports }) => {
    if (sqlite && data?.kind === 'journal-sqlite-owner' && ports.length === 1) {
      attachOwner(ports[0]);
    }
    if (data?.kind === 'journal-demo' && Number.isSafeInteger(data.delayMs))
      delayMs = Math.max(0, Math.min(15_000, data.delayMs));
  });
  serveMessagePort(port, async request => {
    if (request.family === 'runtime.activity') return inspect(request, undefined);
    const requestHost = indexedDb ? (await indexedDb).dispatch : await requestOwner;
    if (request.family !== 'operation') return requestHost(request);
    const parsed = parseOperationProtocolRequest(request.body);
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
      const response = await requestHost(request);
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
  });
  publish();
};
