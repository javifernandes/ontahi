import path from 'node:path';

import { inProcess, runtimeProtocolError, topology } from '@ontahi/core/runtime/protocol';
import {
  createApplicationRuntimeProtocol,
  getCurrentInvocationContext,
  type ApplicationRuntimeProtocol,
  type InvocationContextInput,
} from '@ontahi/core/runtime/server';
import { ontahiExpress } from '@ontahi/runtime-express';
import { createOntahiExpressExplorer } from '@ontahi/runtime-express/explorer';
import {
  createExpressRuntimeProtocolHost,
  type ExpressRuntimeProtocolHost,
} from '@ontahi/runtime-express/runtime-protocol';
import express, { type Express } from 'express';

import { todoAuthenticationMode } from './authentication-mode.js';
import { createTodoAuthentication, type TodoAuthenticationAdapter } from './authentication.js';
import {
  TodoApplication,
  todoCommandProvider,
  todoModelRuntime,
  todoTaskRuntime,
} from './graph.js';
import { todoEventRuntime } from './storage.js';
import { todoRuntimePolicies, type TodoRuntimeAuthority } from './todo-runtime-policies.js';
import { TodoListExportReady } from './todo.js';
import { recommendationVariantCatalog } from './uqbar-experiment.js';

export type CreateTodoExpressAppOptions = {
  authentication?: TodoAuthenticationAdapter;
  publicOrigin?: string;
};

const clientInstanceOrigin = (request: { get(name: string): string | undefined }) => {
  const claimed = request.get('x-ontahi-client-instance');
  const admitted =
    claimed !== undefined && claimed.length <= 256 && /^[A-Za-z0-9._:-]+$/.test(claimed);
  return {
    channel: 'web' as const,
    ...(admitted ? { clientInstanceId: claimed } : {}),
  };
};

type TodoProtocolContext = TodoRuntimeAuthority &
  InvocationContextInput & { topologyViaHttp?: true };

const createTodoExpressRuntime = (options: CreateTodoExpressAppOptions = {}) => {
  const server = express();
  const clientDirectory = path.resolve(process.cwd(), 'dist/client');
  const authentication = options.authentication ?? createTodoAuthentication();
  const modelCommandRuntime = todoModelRuntime;
  const eventWaitFixtureEnabled = process.env.NODE_ENV !== 'production';
  const backendTarget = 'todo-backend';
  const backendId = `node:${crypto.randomUUID()}`;
  const backendTopology = topology({
    targets: {
      [backendTarget]: inProcess({
        receiver: async (request, options) => {
          const context = getCurrentInvocationContext();
          if (!context)
            return runtimeProtocolError(
              'dispatch_unavailable',
              'Todo backend requires an invocation context.',
              request,
            );
          return applicationProtocol.dispatcher(
            request,
            { ...context, principal: context.principal ?? null },
            options,
          );
        },
      }),
    },
    defaultTarget: backendTarget,
    placements: {},
    operationIds: TodoApplication.graph
      .listDomainOperations()
      .filter(operation => operation.exposure === 'bridge')
      .map(operation => operation.id),
  });
  const topologyEnabled = eventWaitFixtureEnabled && process.env.TODO_TOPOLOGY_DEMO === '1';
  const applicationProtocol: ApplicationRuntimeProtocol<TodoProtocolContext> =
    createApplicationRuntimeProtocol({
      application: TodoApplication,
      policies: todoRuntimePolicies,
      topologyInspection: backendTopology.inspection<TodoProtocolContext>({
        authorize: context =>
          topologyEnabled &&
          context.topologyViaHttp === true &&
          (Boolean(context.principal) || authentication.mode === 'disabled'),
        observe: ({ origin }) => {
          const clientId = origin?.channel === 'web' ? origin.clientInstanceId : undefined;
          return {
            instancesByTarget: { [backendTarget]: [{ id: backendId }] },
            storages: [{ id: 'todo-graph', kind: TodoApplication.storage.kind }],
            storageBindings: [{ instanceId: backendId, storageId: 'todo-graph', role: 'graph' }],
            ...(clientId
              ? {
                  viewerClientId: clientId,
                  connections: [{ clientId, instanceId: backendId, transport: 'http' }],
                }
              : {}),
          };
        },
      }),
      projectVariantCatalogs: ({ principal }) =>
        process.env.TODO_MICELIO_EXPERIMENT === '1' &&
        todoCommandProvider &&
        (todoAuthenticationMode === 'disabled' || principal)
          ? [recommendationVariantCatalog]
          : [],
      // This example exposes one shared Todo graph, so authorized callers may receive the same
      // bounded semantic mutations that their invocation committed.
      projectCommittedMutations: mutations => mutations,
      // Event delivery is an explicit authority boundary even though this payload is entirely public.
      projectEventDelivery: delivery => delivery,
      ...(modelCommandRuntime ? { modelCommand: { runtime: modelCommandRuntime } } : {}),
      taskInteractionActor: context =>
        context.principal
          ? { kind: context.principal.kind, id: context.principal.subject }
          : todoAuthenticationMode === 'disabled'
            ? { kind: 'system' }
            : null,
    });

  authentication.mount(server);

  server.use(express.static(clientDirectory));

  // Setup Express for Ontahi App
  server.use(
    ontahiExpress(TodoApplication, {
      legacyRuntimeEndpoints: false,
      ...(eventWaitFixtureEnabled
        ? {
            ingress: {
              providers: {
                'todo-export-fixture': {
                  receive: async (request: globalThis.Request) => {
                    if (request.headers.get('x-todo-export-fixture') !== 'ready') {
                      return { kind: 'rejected', status: 401, error: 'Invalid fixture header.' };
                    }
                    const payload = (await request.json()) as unknown;
                    if (
                      typeof payload !== 'object' ||
                      payload === null ||
                      typeof (payload as Record<string, unknown>).requestId !== 'string'
                    ) {
                      return { kind: 'rejected', status: 400, error: 'requestId is required.' };
                    }
                    const requestId = (payload as { requestId: string }).requestId;
                    return {
                      kind: 'accepted',
                      provider: 'todo-export-fixture',
                      providerKey: 'todo-export-fixture',
                      channel: 'todo.export-ready',
                      event: 'export.ready',
                      deliveryId: request.headers.get('x-todo-delivery') ?? crypto.randomUUID(),
                      correlation: { requestId },
                      payload,
                      status: 202,
                    };
                  },
                },
              },
              eventRoutes: [
                {
                  eventId: TodoListExportReady.id,
                  eventVersion: TodoListExportReady.version,
                  method: 'POST' as const,
                  route: '/fixtures/todo-list-export-ready',
                  provider: 'todo-export-fixture',
                  channel: 'todo.export-ready',
                },
              ],
            },
          }
        : {}),
      explorer: createOntahiExpressExplorer({
        indexFile: path.join(clientDirectory, 'index.html'),
      }),
      runtimeProtocol: {
        receiver: applicationProtocol,
        context: (request): TodoProtocolContext => ({
          principal: authentication.principal(request),
          origin: clientInstanceOrigin(request),
          topologyViaHttp: true,
          modelResourceLimits: { maxAttempts: 3, maxOutputTokens: 1_024 },
          resourceEvidenceDisclosure: 'debug',
        }),
      },
    }),
  );

  // custom app routes
  server.get('/runtime', (_request, response) =>
    response.json({
      storage: TodoApplication.storage.kind,
      taskRuntime: todoTaskRuntime,
      commandChat: Boolean(todoCommandProvider),
      eventWaitDemo: Boolean(todoEventRuntime) && eventWaitFixtureEnabled,
    }),
  );
  server.get('/', (_request, response) =>
    response.sendFile(path.join(clientDirectory, 'index.html')),
  );

  return { application: server, authentication, runtimeProtocol: applicationProtocol };
};

export const createTodoExpressApp = (options: CreateTodoExpressAppOptions = {}): Express =>
  createTodoExpressRuntime(options).application;

export type TodoExpressServer = ExpressRuntimeProtocolHost<TodoRuntimeAuthority>;

export const createTodoExpressServer = (
  options: CreateTodoExpressAppOptions = {},
): TodoExpressServer => {
  const runtime = createTodoExpressRuntime(options);
  return createExpressRuntimeProtocolHost({
    application: runtime.application,
    receiver: runtime.runtimeProtocol,
    ...(options.publicOrigin === undefined ? {} : { publicOrigin: options.publicOrigin }),
    context: async (request): Promise<TodoProtocolContext> => ({
      principal: await runtime.authentication.webSocketPrincipal(request),
      origin: { channel: 'web', clientInstanceId: crypto.randomUUID() },
      modelResourceLimits: { maxAttempts: 3, maxOutputTokens: 1_024 },
      resourceEvidenceDisclosure: 'debug',
    }),
  });
};
