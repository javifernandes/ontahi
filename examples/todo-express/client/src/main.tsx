import { createDiagnosticRuntimeTransportRouter } from '@ontahi/devtools';
import { OntahiDevtools, useRuntimeContextVariant } from '@ontahi/devtools/react';
import {
  createFetchRuntimeTransport,
  createRuntimeGraphClient,
  createWebSocketRuntimeTransport,
  OntahiGraphProvider,
} from '@ontahi/react/graph';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { clientApplication } from '../../src/generated/client-entities.js';

import { App } from './App.js';
import { Explorer } from './Explorer.js';
import {
  loadAuthenticationSession,
  type AuthenticationSession,
  type BootstrapState,
} from './todo-app/bootstrap.js';
import { redactTodoDiagnosticValue } from './todo-app/diagnostic-redaction.js';
import {
  observeTodoEventActivity,
  TodoListCompletedEventIdentity,
} from './todo-app/todo-event-activity.js';
import { UqbarExperiment, useUqbarExperimentState } from './todo-app/UqbarExperiment.js';
import './styles.css';

const queryClient = new QueryClient();
const clientInstanceId = globalThis.crypto.randomUUID();
const diagnosticsHostnames = new Set(['localhost', '127.0.0.1', '[::1]']);
const diagnosticsEnabled =
  import.meta.env.DEV || diagnosticsHostnames.has(globalThis.location.hostname);
const httpTransport = createFetchRuntimeTransport<never>({
  requestInit: () => ({ headers: { 'x-ontahi-client-instance': clientInstanceId } }),
});
const topologyEnabled =
  diagnosticsEnabled && new URLSearchParams(globalThis.location.search).get('topology') === '1';
const runtimeTransport = createDiagnosticRuntimeTransportRouter({
  diagnostics: diagnosticsEnabled
    ? {
        capacity: 500,
        capturePayloads: true,
        redact: redactTodoDiagnosticValue,
      }
    : false,
  transports: {
    http: httpTransport,
    websocket: createWebSocketRuntimeTransport(),
  },
  routing: {
    'graph.read': 'websocket',
    'graph.command': 'websocket',
    operation: 'websocket',
    'model.command': 'http',
    'runtime.variants': 'http',
    'durable.operation.observe': 'websocket',
    'event.observe': 'websocket',
  },
});
const graphClient = createRuntimeGraphClient({ runtimeTransport, application: clientApplication });
const isExplorer = globalThis.location.pathname.startsWith('/explorer');
const devtoolsConsole = {
  initialDocument: 'TodoItem.where(completed = false).many()',
};

const TodoClient = () => {
  const isMicelioDemo = new URLSearchParams(globalThis.location.search).get('demo') === 'micelio';
  const showExperiment =
    new URLSearchParams(globalThis.location.search).get('experiment') === 'uqbar';
  const contextVariant = useRuntimeContextVariant(runtimeTransport, 'TodoList.recommendNextAction');
  const experiment = useUqbarExperimentState(contextVariant);
  const [assistantVisible, setAssistantVisible] = useState(!isMicelioDemo);
  const [authentication, setAuthentication] = useState<BootstrapState<AuthenticationSession>>({
    status: 'loading',
  });
  useEffect(() => {
    void loadAuthenticationSession().then(setAuthentication);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void observeTodoEventActivity(
      runtimeTransport,
      TodoListCompletedEventIdentity,
      () => {
        // The instrumented transport projects the delivery into Devtools Activity.
      },
      controller.signal,
    ).catch(error => {
      if (!controller.signal.aborted) console.error('Todo Event observation failed.', error);
    });
    return () => controller.abort();
  }, []);

  const identity = useMemo(
    () =>
      authentication.status === 'ready' && authentication.value.principal
        ? { principal: authentication.value.principal }
        : {
            principal: null,
            cacheScope: authentication.status === 'ready' ? 'public' : 'session-loading',
          },
    [authentication],
  );
  return (
    <OntahiGraphProvider
      runtime={{ name: 'todo-browser' }}
      identity={identity}
      client={graphClient}
    >
      {isExplorer ? (
        <Explorer />
      ) : (
        <App
          authentication={authentication}
          setAuthentication={setAuthentication}
          assistantVisible={assistantVisible}
          experiment={isMicelioDemo && showExperiment ? experiment : undefined}
        />
      )}
      <OntahiDevtools
        console={devtoolsConsole}
        runtimeTopologyTransport={topologyEnabled ? httpTransport : undefined}
        applicationSettings={
          isMicelioDemo && !isExplorer ? (
            <section className='todo-demo-settings' aria-label='Funciones de Todo'>
              <h3>Funciones de Todo</h3>
              <label className='todo-demo-assistant'>
                <input
                  type='checkbox'
                  checked={assistantVisible}
                  onChange={event => setAssistantVisible(event.target.checked)}
                />
                Asistente de Todo
              </label>
              {showExperiment && assistantVisible && <UqbarExperiment state={experiment} />}
            </section>
          ) : undefined
        }
      />
    </OntahiGraphProvider>
  );
};

createRoot(document.querySelector('#root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <TodoClient />
    </QueryClientProvider>
  </React.StrictMode>,
);
