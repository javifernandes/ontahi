import {
  createRuntimeProtocolResponse,
  type RuntimeActivityExecution,
  type RuntimeProtocolRequestEnvelope,
} from '@ontahi/core/runtime/protocol';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { createOntahiDiagnostics } from '../diagnostics.js';

import { OntahiDevtools } from './ontahi-devtools.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('polls shared executions and clears only the visible shared history', async () => {
  let executions: RuntimeActivityExecution[] = [
    {
      id: 'execution-1',
      operationId: 'Journal.write',
      status: 'completed',
      durationMs: 12,
      input: { text: 'draft' },
      response: { ok: true },
    },
    { id: 'execution-2', operationId: 'Journal.run', status: 'running' },
    { id: 'execution-3', operationId: 'Journal.wait', status: 'waiting' },
    { id: 'execution-4', operationId: 'Journal.fail', status: 'failed' },
  ];
  const request = vi.fn(async (envelope: RuntimeProtocolRequestEnvelope) =>
    createRuntimeProtocolResponse(envelope, {
      kind: 'activity-snapshot',
      runtimeId: 'shared-runtime',
      executions,
    }),
  );
  const diagnostics = createOntahiDiagnostics();
  const clear = vi.spyOn(diagnostics, 'clear');
  const view = render(
    <OntahiDevtools
      diagnostics={diagnostics}
      initiallyOpen
      runtimeActivityTransport={{ request }}
    />,
  );
  const sources = within(screen.getByRole('group', { name: 'Activity source' }));
  expect(sources.getByRole('button', { name: 'Local' }).getAttribute('aria-pressed')).toBe('true');
  expect(request).not.toHaveBeenCalled();

  fireEvent.click(sources.getByRole('button', { name: 'Shared' }));
  expect(screen.getByText('Loading runtime activity…')).toBeTruthy();
  const write = await screen.findByRole('button', { name: /Journal.write/ }, { timeout: 5000 });
  const list = within(screen.getByRole('region', { name: 'Shared runtime executions' }));
  expect(list.getAllByRole('button')).toHaveLength(4);
  expect(request.mock.calls[0]![0]).toMatchObject({
    family: 'runtime.activity',
    body: { version: 1, kind: 'inspect' },
  });

  fireEvent.click(write);
  const detail = within(screen.getByRole('region', { name: 'Shared execution detail' }));
  expect(detail.getByRole('heading', { name: 'Journal.write' })).toBeTruthy();
  expect(detail.getByText('12 ms')).toBeTruthy();
  expect(detail.getByText('Request')).toBeTruthy();
  expect(detail.getByText('Response')).toBeTruthy();
  fireEvent.click(list.getByRole('button', { name: /Journal.wait/ }));
  expect(detail.getByText('waiting')).toBeTruthy();
  expect(detail.queryByText('12 ms')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  expect(await screen.findByText('No shared executions yet.')).toBeTruthy();
  expect(clear).not.toHaveBeenCalled();
  expect(screen.queryByRole('region', { name: 'Shared execution detail' })).toBeNull();
  executions = [
    ...executions,
    { id: 'execution-5', operationId: 'Journal.next', status: 'running' },
  ];
  await screen.findByRole('button', { name: /Journal.next/ }, { timeout: 5000 });
  expect(list.getAllByRole('button')).toHaveLength(1);

  fireEvent.click(sources.getByRole('button', { name: 'Local' }));
  expect(screen.queryByRole('region', { name: 'Shared runtime executions' })).toBeNull();
  view.unmount();
}, 15_000);

it.each(['malformed response', 'transport failure'])(
  'shows unavailable activity after a %s',
  async scenario => {
    const request = vi.fn(async (envelope: RuntimeProtocolRequestEnvelope) => {
      if (scenario === 'transport failure') throw new Error('Disconnected');
      return createRuntimeProtocolResponse(envelope, {
        kind: 'activity-snapshot',
        runtimeId: 'worker',
        executions: null,
      });
    });
    render(
      <OntahiDevtools
        diagnostics={createOntahiDiagnostics()}
        initiallyOpen
        runtimeActivityTransport={{ request }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Shared' }));
    expect(await screen.findByText('Runtime activity unavailable.')).toBeTruthy();
  },
);

it('restores the open preference and persists subsequent toggles', () => {
  const key = 'ontahi-test-devtools-open';
  const preferences = new Map([[key, 'closed']]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => preferences.get(key) ?? null,
    setItem: (key: string, value: string) => preferences.set(key, value),
  });
  const props = { diagnostics: createOntahiDiagnostics(), openPreferenceKey: key };
  const view = render(<OntahiDevtools {...props} initiallyOpen />);
  fireEvent.click(screen.getByRole('button', { name: 'Open Ontahí Devtools' }));
  expect(preferences.get(key)).toBe('open');
  view.unmount();
  render(<OntahiDevtools {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Close Devtools' }));
  expect(preferences.get(key)).toBe('closed');
});

it('keeps the panel usable when preference storage is inaccessible', () => {
  const deny = () => {
    throw new Error('Blocked');
  };
  const getItem = vi.fn(deny);
  const setItem = vi.fn(deny);
  vi.stubGlobal('localStorage', { getItem, setItem });
  render(<OntahiDevtools diagnostics={createOntahiDiagnostics()} openPreferenceKey='blocked' />);
  fireEvent.click(screen.getByRole('button', { name: 'Open Ontahí Devtools' }));
  expect(screen.getByRole('button', { name: 'Close Devtools' })).toBeTruthy();
  expect(getItem).toHaveBeenCalledWith('blocked');
  expect(setItem).toHaveBeenCalledWith('blocked', 'open');
});

it('aborts an in-flight shared activity request when switching back to local', async () => {
  let signal: AbortSignal | undefined;
  const request = vi.fn(
    (envelope: RuntimeProtocolRequestEnvelope, options?: { signal?: AbortSignal }) =>
      new Promise<ReturnType<typeof createRuntimeProtocolResponse>>(resolve => {
        signal = options?.signal;
        signal?.addEventListener('abort', () =>
          resolve(
            createRuntimeProtocolResponse(envelope, {
              kind: 'activity-snapshot',
              runtimeId: 'worker',
              executions: [],
            }),
          ),
        );
      }),
  );
  render(
    <OntahiDevtools
      diagnostics={createOntahiDiagnostics()}
      initiallyOpen
      runtimeActivityTransport={{ request }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Shared' }));
  expect(signal?.aborted).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Local' }));
  expect(signal?.aborted).toBe(true);
  expect(screen.queryByRole('region', { name: 'Shared runtime executions' })).toBeNull();
});
