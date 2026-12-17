import { expect, expectTypeOf, it, vi } from 'vitest';

import {
  createRuntimeProtocolDispatcher,
  createRuntimeProtocolRequest,
  createRuntimeProtocolResponse,
  createRuntimeTopologyClient,
  createRuntimeTopologyHandler,
  inProcess,
  topology,
  type RuntimeTopologyInspection,
  type RuntimeTopologySnapshot,
} from './index.js';

it('preserves the public topology discriminants', () => {
  expectTypeOf<RuntimeTopologyInspection['kind']>().toEqualTypeOf<
    'topology-snapshot' | 'topology-denied'
  >();
  expectTypeOf<ReturnType<typeof createRuntimeTopologyClient>['inspect']>().returns.toEqualTypeOf<
    Promise<RuntimeTopologyInspection>
  >();
  expectTypeOf<
    RuntimeTopologySnapshot['targets'][number]['operations'][number]['source']
  >().toEqualTypeOf<'explicit' | 'default'>();
});

it('authorizes topology inspection before reading and projects only protocol fields', async () => {
  const inspect = vi.fn(() => ({
    kind: 'topology-snapshot' as const,
    connections: [
      {
        clientId: 'tab-1',
        instanceId: 'worker-1',
        transport: 'message-port' as const,
        credential: 'private',
      },
    ],
    targets: [
      {
        id: 'compute',
        credential: 'private',
        operations: [{ id: 'Submission.evaluate', source: 'explicit' as const }],
        instances: [{ id: 'worker-1', endpoint: 'private' }],
      },
    ],
  }));
  const dispatch = createRuntimeProtocolDispatcher<{ allowed: boolean }>({
    handlers: {
      'runtime.topology': createRuntimeTopologyHandler({
        authorize: context => context.allowed,
        inspect,
      }),
    },
  });
  const denied = createRuntimeTopologyClient({
    request: request => dispatch(request, { allowed: false }),
  });
  const allowed = createRuntimeTopologyClient({
    request: request => dispatch(request, { allowed: true }),
  });
  await expect(denied.inspect()).resolves.toEqual({ kind: 'topology-denied' });
  expect(inspect).not.toHaveBeenCalled();
  await expect(allowed.inspect()).resolves.toEqual({
    kind: 'topology-snapshot',
    connections: [{ clientId: 'tab-1', instanceId: 'worker-1', transport: 'message-port' }],
    targets: [
      {
        id: 'compute',
        operations: [{ id: 'Submission.evaluate', source: 'explicit' }],
        instances: [{ id: 'worker-1' }],
      },
    ],
  });
  const malformed = createRuntimeProtocolRequest({
    id: 'bad-request',
    family: 'runtime.topology',
    body: { version: 1, kind: 'inspect', allowed: true },
  });
  await expect(dispatch(malformed, { allowed: false })).resolves.toHaveProperty(
    'error.code',
    'invalid_family_request',
  );
  expect(inspect).toHaveBeenCalledOnce();
});

it('rejects invalid snapshot replies at the client', async () => {
  const client = createRuntimeTopologyClient({
    request: async request =>
      createRuntimeProtocolResponse(request, {
        kind: 'topology-snapshot',
        targets: [{ id: 'compute' }],
      }),
  });
  await expect(client.inspect()).rejects.toThrow('Invalid runtime topology response');
});

it('derives placements from composition and merges only authorized observations', async () => {
  const receiver = vi.fn();
  const deployment = topology({
    targets: { main: inProcess({ receiver }), compute: inProcess({ receiver }) },
    operationIds: ['Submission.submit'],
    placements: { 'Submission.evaluate': 'compute' },
    defaultTarget: 'main',
  });
  const observe = vi.fn(() => ({
    storages: [{ id: 'classroom-graph', kind: 'sqlite', path: 'private' }],
    storageBindings: [
      { instanceId: 'worker-1', storageId: 'classroom-graph', role: 'graph' as const },
      { instanceId: 'hidden', storageId: 'classroom-graph', role: 'graph' as const },
    ],
    instancesByTarget: { compute: [{ id: 'worker-1' }], unknown: [{ id: 'hidden' }] },
    connections: [
      { clientId: 'tab', instanceId: 'worker-1', transport: 'message-port' as const },
      { clientId: 'tab', instanceId: 'hidden', transport: 'message-port' as const },
    ],
  }));
  const dispatch = createRuntimeProtocolDispatcher<{ allowed: boolean }>({
    handlers: {
      'runtime.topology': deployment.inspection({ authorize: context => context.allowed, observe }),
    },
  });
  const inspect = (allowed: boolean) =>
    createRuntimeTopologyClient({
      request: request => dispatch(request, { allowed }),
    }).inspect();
  await expect(inspect(false)).resolves.toEqual({ kind: 'topology-denied' });
  expect(observe).not.toHaveBeenCalled();
  await expect(inspect(true)).resolves.toEqual({
    kind: 'topology-snapshot',
    targets: [
      { id: 'main', instances: [], operations: [{ id: 'Submission.submit', source: 'default' }] },
      {
        id: 'compute',
        instances: [{ id: 'worker-1' }],
        operations: [{ id: 'Submission.evaluate', source: 'explicit' }],
      },
    ],
    storages: [{ id: 'classroom-graph', kind: 'sqlite' }],
    storageBindings: [{ instanceId: 'worker-1', storageId: 'classroom-graph', role: 'graph' }],
    connections: [{ clientId: 'tab', instanceId: 'worker-1', transport: 'message-port' }],
  });
  expect(receiver).not.toHaveBeenCalled();
});

it('reports configured targets without requiring storage observations', async () => {
  const deployment = topology({
    targets: { main: inProcess({ receiver: vi.fn() }) },
    placements: {},
  });
  const dispatch = createRuntimeProtocolDispatcher({
    handlers: { 'runtime.topology': deployment.inspection({ authorize: () => true }) },
  });
  const client = createRuntimeTopologyClient({ request: request => dispatch(request, undefined) });

  await expect(client.inspect()).resolves.toEqual({
    kind: 'topology-snapshot',
    targets: [{ id: 'main', instances: [], operations: [] }],
  });
});
