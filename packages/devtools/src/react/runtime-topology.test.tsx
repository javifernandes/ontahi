// @vitest-environment jsdom
import {
  createRuntimeProtocolResponse,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { createOntahiDiagnostics } from '../diagnostics.js';

import { OntahiDevtools } from './ontahi-devtools.js';

afterEach(cleanup);

it('loads topology on demand and refreshes the connected instances', async () => {
  let instances = [{ id: 'worker-1' }];
  const request = vi.fn<RuntimeTransport['request']>(async request =>
    createRuntimeProtocolResponse(request, {
      kind: 'topology-snapshot',
      targets: [
        {
          id: 'main',
          instances: [{ id: 'thread-0' }],
          operations: [{ id: 'Submission.submit', source: 'default' }],
        },
        {
          id: 'compute',
          instances,
          operations: [{ id: 'Submission.evaluate', source: 'explicit' }],
        },
      ],
    }),
  );
  render(
    <OntahiDevtools
      diagnostics={createOntahiDiagnostics()}
      initiallyOpen
      runtimeTopologyTransport={{ request }}
    />,
  );
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Topology' }));
  const compute = await screen.findByRole('button', { name: 'compute 1 connected' });
  expect(screen.getByText('Submission.submit')).toBeTruthy();
  fireEvent.click(compute);
  expect(compute.getAttribute('aria-pressed')).toBe('true');
  expect(
    within(screen.getByRole('region', { name: 'Instances' })).getByText('worker-1'),
  ).toBeTruthy();
  expect(
    within(screen.getByRole('region', { name: 'Placements' })).getByText('Submission.evaluate'),
  ).toBeTruthy();
  expect(screen.queryByText('Submission.submit')).toBeNull();
  expect(request.mock.calls[0]?.[0]).toMatchObject({
    family: 'runtime.topology',
    body: { version: 1, kind: 'inspect' },
  });
  instances = [];
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText('No connected instances')).toBeTruthy();
  expect(
    screen.getByRole('button', { name: 'compute Disconnected' }).getAttribute('aria-pressed'),
  ).toBe('true');
  expect(screen.getByText('Submission.evaluate')).toBeTruthy();
});

it('shows access denied without showing topology', async () => {
  const transport: RuntimeTransport = {
    request: async request => createRuntimeProtocolResponse(request, { kind: 'topology-denied' }),
  };
  render(
    <OntahiDevtools
      diagnostics={createOntahiDiagnostics()}
      initiallyOpen
      runtimeTopologyTransport={transport}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Topology' }));
  expect(await screen.findByText('Topology access denied.')).toBeTruthy();
});

it('falls back to Activity when the topology transport is removed', async () => {
  const diagnostics = createOntahiDiagnostics();
  const transport: RuntimeTransport = {
    request: async request =>
      createRuntimeProtocolResponse(request, { kind: 'topology-snapshot', targets: [] }),
  };
  const panel = render(
    <OntahiDevtools diagnostics={diagnostics} initiallyOpen runtimeTopologyTransport={transport} />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Topology' }));
  expect(await screen.findByText('No visible targets.')).toBeTruthy();

  panel.rerender(<OntahiDevtools diagnostics={diagnostics} initiallyOpen />);
  expect(screen.getByRole('button', { name: /^Activity/, pressed: true })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Runtime traffic' })).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Runtime topology' })).toBeNull();
});

it('switches between the connection diagram and targets, preserving the selected destination', async () => {
  const transport: RuntimeTransport = {
    request: async request =>
      createRuntimeProtocolResponse(request, {
        kind: 'topology-snapshot',
        storages: [{ id: 'journal-graph', kind: 'indexeddb' }],
        storageBindings: [
          { instanceId: 'shared-worker:1', storageId: 'journal-graph', role: 'graph' },
        ],
        viewerClientId: 'tab-2',
        targets: [
          { id: 'worker', instances: [{ id: 'shared-worker:1' }], operations: [] },
          { id: 'offline', instances: [], operations: [] },
          { id: 'backend', instances: [{ id: 'node:1' }], operations: [] },
        ],
        connections: [
          { clientId: 'tab-1', instanceId: 'shared-worker:1', transport: 'message-port' },
          { clientId: 'tab-2', instanceId: 'shared-worker:1', transport: 'message-port' },
        ],
      }),
  };
  render(
    <OntahiDevtools
      diagnostics={createOntahiDiagnostics()}
      initiallyOpen
      runtimeTopologyTransport={transport}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Topology' }));
  const diagram = within(await screen.findByRole('group', { name: 'Runtime connections' }));
  expect(diagram.getAllByText('Browser tab')).toHaveLength(2);
  expect(diagram.getAllByText('IndexedDB')).toHaveLength(1);
  expect(
    within(screen.getByRole('region', { name: 'Storage' })).getByText('IndexedDB'),
  ).toBeTruthy();
  expect(diagram.getByText('This tab').parentElement?.title).toBe('tab-2');
  fireEvent.click(diagram.getByRole('button', { name: 'offline Disconnected' }));
  expect(screen.getByRole('heading', { name: 'offline' })).toBeTruthy();
  fireEvent.click(diagram.getByRole('button', { name: 'backend node' }));
  expect(screen.getByRole('heading', { name: 'backend' })).toBeTruthy();
  fireEvent.click(diagram.getByRole('button', { name: 'worker shared-worker' }));
  fireEvent.click(screen.getByRole('button', { name: 'Targets' }));
  expect(screen.getByRole('button', { name: 'worker 1 connected', pressed: true })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Diagram' }));
  expect(screen.getByRole('button', { name: 'worker shared-worker', pressed: true })).toBeTruthy();
});

it('reports a failed inspection and recovers on refresh', async () => {
  const request = vi
    .fn<RuntimeTransport['request']>()
    .mockRejectedValueOnce(new Error('Disconnected'))
    .mockImplementation(async request =>
      createRuntimeProtocolResponse(request, {
        kind: 'topology-snapshot',
        targets: [],
        connections: [],
      }),
    );
  render(
    <OntahiDevtools
      diagnostics={createOntahiDiagnostics()}
      initiallyOpen
      runtimeTopologyTransport={{ request }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Topology' }));
  expect(screen.getByRole('status').textContent).toBe('Loading topology…');
  expect((await screen.findByRole('alert')).textContent).toBe('Runtime topology is unavailable.');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText('No visible targets.')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
});

it('labels the configured adapters and shows only bindings for the selected runtime', async () => {
  const kinds = [
    ['postgres', 'PostgreSQL'],
    ['sqlite', 'SQLite'],
    ['mysql', 'MySQL'],
    ['in-memory', 'In memory'],
    ['custom', 'custom'],
  ] as const;
  const request = vi.fn<RuntimeTransport['request']>().mockImplementation(async request =>
    createRuntimeProtocolResponse(request, {
      kind: 'topology-snapshot',
      connections: [],
      targets: kinds.map(([kind]) => ({
        id: kind + '-target',
        instances: [{ id: 'runtime:' + kind }],
        operations: [],
      })),
      storages: kinds.map(([kind]) => ({ id: kind + '-store', kind })),
      storageBindings: kinds.map(([kind]) => ({
        instanceId: 'runtime:' + kind,
        storageId: kind + '-store',
        role: 'graph',
      })),
    }),
  );
  render(
    <OntahiDevtools
      diagnostics={createOntahiDiagnostics()}
      initiallyOpen
      runtimeTopologyTransport={{ request }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Topology' }));
  const diagram = within(await screen.findByRole('group', { name: 'Runtime connections' }));
  for (const [kind, label] of kinds) {
    expect(diagram.getByText(label, { exact: true })).toBeTruthy();
    fireEvent.click(diagram.getByRole('button', { name: kind + '-target runtime' }));
    expect(
      within(screen.getByRole('region', { name: 'Storage' })).getByText(label, { exact: true }),
    ).toBeTruthy();
  }

  request.mockImplementation(async request =>
    createRuntimeProtocolResponse(request, {
      kind: 'topology-snapshot',
      connections: [],
      targets: [{ id: 'main', instances: [{ id: 'runtime:main' }], operations: [] }],
      storages: [{ id: 'unbound', kind: 'sqlite' }],
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByRole('button', { name: 'main runtime' })).toBeTruthy();
  expect(screen.queryByRole('list', { name: 'Bound storages' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Storage' })).toBeNull();
});
