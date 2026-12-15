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
