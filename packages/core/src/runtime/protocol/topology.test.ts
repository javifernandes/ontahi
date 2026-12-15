import { expect, it, vi } from 'vitest';

import {
  createRuntimeProtocolRequest,
  createRuntimeProtocolResponse,
  RUNTIME_PROTOCOL_COMMITTED_MUTATIONS_CAPABILITY,
  RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY,
} from './envelope.js';
import { externalTarget, inProcess, topology } from './topology.js';
import type { RuntimeTransport } from './transport.js';

const echo: RuntimeTransport['request'] = async request =>
  createRuntimeProtocolResponse(request, {
    operationId: (request.body as { operationId: string }).operationId,
  });

it('uses the default only for Operations without explicit placement', async () => {
  const receiver = vi.fn(echo);
  const remote = vi
    .fn<RuntimeTransport['request']>()
    .mockRejectedValue(new Error('Reply unavailable'));
  const deployment = topology({
    targets: { main: inProcess({ receiver }), remote: externalTarget({ request: remote }) },
    defaultTarget: 'main',
    placements: { 'Submission.evaluate': 'remote' },
  });
  const runtime = await deployment.start();
  await expect(runtime.invoke('Submission.submit', {})).resolves.toEqual({
    operationId: 'Submission.submit',
  });
  await expect(runtime.invoke('Submission.evaluate', {})).rejects.toThrow('Reply unavailable');
  expect(receiver).toHaveBeenCalledTimes(1);
  expect(remote).toHaveBeenCalledTimes(1);
  await runtime.close();
  await expect(runtime.invoke('Submission.submit', {})).rejects.toThrow('Topology is closed');
});

it('preserves Operation validation details before routing', async () => {
  const receiver = vi.fn(echo);
  const onRoute = vi.fn();
  const deployment = topology({
    targets: { main: inProcess({ receiver }) },
    defaultTarget: 'main',
    placements: {},
  });
  const runtime = await deployment.start({ onRoute });
  const request = createRuntimeProtocolRequest({
    id: 'unsupported-version',
    family: 'operation',
    body: { version: 2, kind: 'invoke', operationId: 'Submission.submit', input: {} },
  });

  await expect(runtime.transport.request(request)).resolves.toMatchObject({
    error: {
      code: 'invalid_family_request',
      message: 'Runtime Protocol family operation rejected its request body.',
      details: { familyError: { error: { code: 'unsupported_version' } } },
    },
  });
  expect(onRoute).not.toHaveBeenCalled();
  expect(receiver).not.toHaveBeenCalled();
  await runtime.close();
});

it('rejects unknown placements before mounting any target', () => {
  const start = vi.fn();
  expect(() => topology({ targets: { main: { start } }, placements: { op: 'unknown' } })).toThrow(
    'Unknown topology target',
  );
  expect(() =>
    topology({ targets: { main: { start } }, placements: {}, defaultTarget: 'unknown' }),
  ).toThrow('Unknown topology target');
  expect(start).not.toHaveBeenCalled();
});

it('closes every mounted target in reverse order when a later target fails to start', async () => {
  const closed: string[] = [];
  const target = (id: string) => ({
    start: () => ({
      transport: { request: echo },
      close: () => {
        closed.push(id);
      },
    }),
  });
  const deployment = topology({
    targets: {
      first: target('first'),
      second: target('second'),
      broken: {
        start: () => {
          throw new Error('Startup failed');
        },
      },
    },
    placements: {},
  });
  await expect(deployment.start()).rejects.toThrow('Startup failed');
  expect(closed).toEqual(['second', 'first']);
});

it('closes owned targets once and leaves external targets host-owned', async () => {
  const close = vi.fn();
  const externalClose = vi.fn();
  const external = { request: echo, close: externalClose };
  const deployment = topology({
    targets: {
      owned: { start: () => ({ transport: { request: echo }, close }) },
      remote: externalTarget(external),
    },
    placements: {},
  });
  const runtime = await deployment.start();
  await Promise.all([runtime.close(), runtime.close()]);
  expect(close).toHaveBeenCalledTimes(1);
  expect(externalClose).not.toHaveBeenCalled();
});

it('removes unauthorized placement evidence while preserving negotiated mutations', async () => {
  const receiver = vi.fn<RuntimeTransport['request']>(async request =>
    createRuntimeProtocolResponse(
      request,
      { kind: 'invocation-result', result: { ok: true } },
      {
        committedMutations: {
          precision: 'widened',
          mutations: [{ effect: { kind: 'graph-change' }, provenance: 'conservative' }],
        },
        placement: { observedRuntimeId: 'private-worker' },
      },
    ),
  );
  const reportError = vi.fn();
  const runtime = await topology({
    targets: { main: inProcess({ receiver }) },
    placements: {},
    defaultTarget: 'main',
  }).start({
    reportError,
    authorizePlacement: () => {
      throw new Error('Policy unavailable');
    },
  });
  const request = createRuntimeProtocolRequest({
    id: 'placement-denied',
    family: 'operation',
    body: { version: 1, kind: 'invoke', operationId: 'Submission.evaluate', input: {} },
    accepts: [
      RUNTIME_PROTOCOL_COMMITTED_MUTATIONS_CAPABILITY,
      RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY,
    ],
  });
  const response = await runtime.transport.request(request);
  expect(reportError).toHaveBeenCalledWith(new Error('Policy unavailable'), request);
  expect(receiver.mock.calls[0]?.[0].accepts).toEqual([
    RUNTIME_PROTOCOL_COMMITTED_MUTATIONS_CAPABILITY,
  ]);
  expect(response).toHaveProperty('metadata.committedMutations');
  expect(response).not.toHaveProperty('metadata.placement');
  await runtime.close();
});

it('preserves successful invocations with oversized placement identifiers', async () => {
  const runtime = await topology({
    targets: { main: inProcess({ receiver: echo }) },
    placements: {},
    defaultTarget: 'main',
  }).start({ authorizePlacement: () => true });
  const response = await runtime.transport.request(
    createRuntimeProtocolRequest({
      id: 'placement-test',
      family: 'operation',
      body: { version: 1, kind: 'invoke', operationId: 'a'.repeat(257), input: {} },
      accepts: [RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY],
    }),
  );
  expect(response).toHaveProperty('body');
  expect(response).not.toHaveProperty('metadata.placement');
  await runtime.close();
});

it('cancels pending placement authorization before calling the receiver', async () => {
  const receiver = vi.fn(echo);
  const authorizePlacement = vi.fn(() => new Promise<boolean>(() => {}));
  const runtime = await topology({
    targets: { main: inProcess({ receiver }) },
    placements: {},
    defaultTarget: 'main',
  }).start({ authorizePlacement });
  const controller = new AbortController();
  const pending = runtime.transport.request(
    createRuntimeProtocolRequest({
      id: 'placement-test',
      family: 'operation',
      body: { version: 1, kind: 'invoke', operationId: 'Submission.evaluate', input: {} },
      accepts: [RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY],
    }),
    { signal: controller.signal },
  );
  expect(authorizePlacement).toHaveBeenCalledOnce();
  const reason = new Error('Canceled by caller');
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
  expect(receiver).not.toHaveBeenCalled();
  await runtime.close();
});

it.each([
  { ok: true, outcome: 'completed', source: 'default', observedRuntimeId: 'local-worker' },
  { ok: false, outcome: 'operation-failed', source: 'explicit', observedRuntimeId: undefined },
  { ok: undefined, outcome: 'response-received', source: 'default', observedRuntimeId: undefined },
])(
  'projects the $outcome route and retains mutation evidence',
  async ({ ok, outcome, source, observedRuntimeId }) => {
    const operationId = 'Submission.evaluate';
    const committedMutations = { precision: 'intensional', mutations: [] } as const;
    const runtime = await topology({
      targets: {
        worker: externalTarget({
          ...(source === 'explicit' ? {} : { descriptor: { kind: 'in-process' } }),
          request: async request =>
            createRuntimeProtocolResponse(
              request,
              ok === undefined ? { kind: 'queued' } : { result: { ok } },
              {
                committedMutations,
                ...(ok === false ? {} : { mutationCommitId: 'commit-1' }),
                ...(observedRuntimeId ? { placement: { observedRuntimeId } } : {}),
              },
            ),
        }),
      },
      placements: source === 'explicit' ? { [operationId]: 'worker' } : {},
      defaultTarget: 'worker',
    }).start({ authorizePlacement: async () => true });
    const response = await runtime.transport.request(
      createRuntimeProtocolRequest({
        id: 'route-evidence',
        family: 'operation',
        body: { version: 1, kind: 'invoke', operationId, input: {} },
        accepts: [
          RUNTIME_PROTOCOL_COMMITTED_MUTATIONS_CAPABILITY,
          RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY,
        ],
      }),
      { signal: new AbortController().signal },
    );
    expect(response).toHaveProperty('metadata.committedMutations', committedMutations);
    expect(response).toHaveProperty('metadata.placement.decisions', [
      {
        requestId: 'route-evidence',
        operationId,
        source,
        targetId: 'worker',
        ...(source === 'explicit' ? {} : { transport: 'in-process' }),
        ...(observedRuntimeId ? { observedRuntimeId } : {}),
        outcome,
      },
    ]);
    await runtime.close();
  },
);
