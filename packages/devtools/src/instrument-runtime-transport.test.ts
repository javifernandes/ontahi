import type { TaskRunIdentity, TaskSnapshot } from '@ontahi/core/runtime/contracts';
import {
  createRuntimeTransportRouter,
  createRuntimeProtocolRequest,
  createRuntimeProtocolResponse,
  runtimeProtocolError,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import { createOntahiDiagnostics } from './diagnostics.js';
import { instrumentRuntimeTransport } from './instrument-runtime-transport.js';

import type { DurableTextFragment, OntahiDiagnosticsOptions } from './index.js';

const request = (id: string) =>
  createRuntimeProtocolRequest({ id, family: 'graph.read', body: { query: 'todos' } });

describe('instrumentRuntimeTransport', () => {
  it('annotates the matching client-triggered Graph Read without changing its wire response', async () => {
    const diagnostics = createOntahiDiagnostics({ capturePayloads: true, redact: value => value });
    const graphRead = {
      version: 1 as const,
      kind: 'graph-read' as const,
      selection: {
        kind: 'selection' as const,
        entityName: 'TodoList',
        expression: { kind: 'all' as const },
      },
      mode: 'run' as const,
      orderBy: [],
    };
    const runtimeRequest = createRuntimeProtocolRequest({
      id: 'refresh-1',
      family: 'graph.read',
      body: graphRead,
    });
    const response = createRuntimeProtocolResponse(runtimeRequest, {
      kind: 'graph-read-result',
      value: [{ id: 'list-1' }],
    });
    const transport: RuntimeTransport = instrumentRuntimeTransport({
      diagnostics,
      id: 'websocket',
      kind: 'websocket',
      transport: { request: vi.fn().mockResolvedValue(response) },
    });
    transport.causality?.associateGraphReadRefreshes([graphRead], {
      kind: 'committed-mutations',
      commitIds: ['commit-1'],
      overflow: false,
    });

    await expect(transport.request(runtimeRequest)).resolves.toBe(response);
    expect(response.body).not.toHaveProperty('causedBy');
    expect(diagnostics.inspect().events.slice(-1)[0]).toMatchObject({
      kind: 'exchange.settled',
      response: {
        body: {
          kind: 'graph-read-result',
          causedBy: {
            kind: 'committed-mutations',
            commitIds: ['commit-1'],
            overflow: false,
          },
        },
      },
    });
  });

  it('records one self-contained exchange without changing its result', async () => {
    let time = 10;
    const diagnostics = createOntahiDiagnostics({ capacity: 2, now: () => time++ });
    const runtimeRequest = request('request-1');
    const response = createRuntimeProtocolResponse(runtimeRequest, { rows: 2 });
    const close = vi.fn();
    const transport = instrumentRuntimeTransport({
      diagnostics,
      id: 'http',
      kind: 'fetch',
      transport: { request: vi.fn().mockResolvedValue(response), close },
    });

    await expect(transport.request(runtimeRequest)).resolves.toBe(response);
    expect(transport.close).toBe(close);
    expect(diagnostics.inspect().events).toEqual([
      {
        kind: 'exchange.started',
        at: 10,
        exchangeId: 'request-1',
        requestId: 'request-1',
        family: 'graph.read',
        transportId: 'http',
        transportKind: 'fetch',
        startedAt: 10,
      },
      {
        kind: 'exchange.settled',
        at: 11,
        exchangeId: 'request-1',
        requestId: 'request-1',
        family: 'graph.read',
        transportId: 'http',
        transportKind: 'fetch',
        startedAt: 10,
        durationMs: 1,
        outcome: 'success',
      },
    ]);
  });

  it('keeps terminal identity when capacity eviction removes the start event', async () => {
    const diagnostics = createOntahiDiagnostics({ capacity: 1 });
    const runtimeRequest = request('request-evicted');
    const transport = instrumentRuntimeTransport({
      diagnostics,
      id: 'http',
      kind: 'fetch',
      transport: {
        request: vi.fn().mockResolvedValue(createRuntimeProtocolResponse(runtimeRequest, null)),
      },
    });

    await transport.request(runtimeRequest);

    expect(diagnostics.inspect().events).toMatchObject([
      {
        kind: 'exchange.settled',
        exchangeId: 'request-evicted',
        family: 'graph.read',
        transportId: 'http',
        outcome: 'success',
      },
    ]);
  });

  it('classifies protocol, transport, and abort outcomes', async () => {
    const protocolDiagnostics = createOntahiDiagnostics();
    const runtimeRequest = request('request-protocol');
    const protocolTransport = instrumentRuntimeTransport({
      diagnostics: protocolDiagnostics,
      id: 'websocket',
      kind: 'websocket',
      transport: {
        request: vi
          .fn()
          .mockResolvedValue(
            runtimeProtocolError('family_unavailable', 'Unavailable', runtimeRequest),
          ),
      },
    });
    await protocolTransport.request(runtimeRequest);
    expect(protocolDiagnostics.inspect().events.slice(-1)[0]).toMatchObject({
      kind: 'exchange.settled',
      outcome: 'protocol-error',
      transportId: 'websocket',
    });

    const failedDiagnostics = createOntahiDiagnostics();
    const failedTransport = instrumentRuntimeTransport({
      diagnostics: failedDiagnostics,
      id: 'http',
      kind: 'fetch',
      transport: { request: vi.fn().mockRejectedValue(new Error('offline')) },
    });
    await expect(failedTransport.request(request('request-failed'))).rejects.toThrow('offline');
    expect(failedDiagnostics.inspect().events.slice(-1)[0]).toMatchObject({
      kind: 'exchange.settled',
      outcome: 'transport-error',
    });

    const controller = new AbortController();
    controller.abort();
    await expect(
      failedTransport.request(request('request-aborted'), { signal: controller.signal }),
    ).rejects.toThrow('offline');
    expect(failedDiagnostics.inspect().events.slice(-1)[0]).toMatchObject({
      kind: 'exchange.settled',
      outcome: 'aborted',
    });
  });

  it('redacts captured envelopes before subscriber delivery', async () => {
    const listener = vi.fn();
    const diagnostics = createOntahiDiagnostics({
      capturePayloads: true,
      redact: value =>
        typeof value === 'object' && value !== null && 'token' in value
          ? { ...value, token: '[redacted]' }
          : value,
    });
    diagnostics.subscribe(listener);
    const runtimeRequest = createRuntimeProtocolRequest({
      id: 'request-secret',
      family: 'operation',
      body: { token: 'secret', name: 'createTodo' },
    });
    const transport = instrumentRuntimeTransport({
      diagnostics,
      id: 'http',
      kind: 'fetch',
      transport: {
        request: vi
          .fn()
          .mockResolvedValue(createRuntimeProtocolResponse(runtimeRequest, { ok: true })),
      },
    });

    await transport.request(runtimeRequest);

    expect(listener).toHaveBeenCalled();
    expect(diagnostics.inspect().events[0]).toMatchObject({
      request: { body: { token: '[redacted]', name: 'createTodo' } },
    });
  });

  it('isolates failing subscribers from the transport and other subscribers', async () => {
    const diagnostics = createOntahiDiagnostics();
    const failingListener = vi.fn(() => {
      throw new Error('subscriber failed');
    });
    const healthyListener = vi.fn();
    diagnostics.subscribe(failingListener);
    diagnostics.subscribe(healthyListener);
    const runtimeRequest = request('request-subscriber-failure');
    const response = createRuntimeProtocolResponse(runtimeRequest, { rows: 1 });
    const baseRequest = vi.fn().mockResolvedValue(response);
    const transport = instrumentRuntimeTransport({
      diagnostics,
      id: 'http',
      kind: 'fetch',
      transport: { request: baseRequest },
    });

    await expect(transport.request(runtimeRequest)).resolves.toBe(response);

    expect(baseRequest).toHaveBeenCalledOnce();
    expect(failingListener).toHaveBeenCalledTimes(2);
    expect(healthyListener).toHaveBeenCalledTimes(2);
    expect(diagnostics.inspect().events).toHaveLength(2);
  });

  it('omits payloads when redaction or cloning fails without affecting the exchange', async () => {
    const redact = vi.fn(() => {
      throw new Error('redaction failed');
    });
    const diagnostics = createOntahiDiagnostics({ capturePayloads: true, redact });
    const runtimeRequest = request('request-redaction-failure');
    const response = createRuntimeProtocolResponse(runtimeRequest, { rows: 1 });
    Object.defineProperty(response.body, 'rows', {
      enumerable: true,
      get: () => {
        throw new Error('cloning failed');
      },
    });
    const baseRequest = vi.fn().mockResolvedValue(response);
    const transport = instrumentRuntimeTransport({
      diagnostics,
      id: 'http',
      kind: 'fetch',
      transport: { request: baseRequest },
    });

    await expect(transport.request(runtimeRequest)).resolves.toBe(response);

    expect(baseRequest).toHaveBeenCalledOnce();
    expect(redact).toHaveBeenCalledOnce();
    expect(diagnostics.inspect().events).toMatchObject([
      { kind: 'exchange.started' },
      { kind: 'exchange.settled', outcome: 'success' },
    ]);
    expect(diagnostics.inspect().events[0]).not.toHaveProperty('request');
    expect(diagnostics.inspect().events[1]).not.toHaveProperty('response');
  });

  it('projects host-selected text once per retained run and leaves transport snapshots intact', async () => {
    type Projection = NonNullable<OntahiDiagnosticsOptions['projectDurableText']>;
    expectTypeOf<Projection>().toEqualTypeOf<
      (snapshot: TaskSnapshot) => DurableTextFragment | undefined
    >();
    expectTypeOf<DurableTextFragment>().toEqualTypeOf<{
      readonly id: string;
      readonly text: string;
    }>();
    const run = { taskId: 'task-1', runId: 'run-1' };
    const snapshot: TaskSnapshot = {
      ...run,
      status: 'completed',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const diagnostics = createOntahiDiagnostics({
      projectDurableText: () => ({ id: 'fragment-1', text: 'the new text' }),
    });
    const transport = instrumentRuntimeTransport({
      diagnostics,
      id: 'socket',
      kind: 'websocket',
      transport: {
        request: vi.fn(),
        durableOperation: {
          observe: async function* <TResult>(observedRun: TaskRunIdentity) {
            expect(observedRun).toEqual(run);
            yield snapshot as TaskSnapshot<TResult>;
          },
        },
      },
    });
    for (let observation = 0; observation < 2; observation++) {
      for await (const value of transport.durableOperation.observe(run)) {
        expect(value).toBe(snapshot);
      }
    }
    const fragments = diagnostics
      .inspect()
      .events.filter(event => event.kind === 'observation.text');
    expect(fragments).toMatchObject([
      { run, sequence: 1, fragment: { id: 'fragment-1', text: 'the new text' } },
    ]);
  });

  it('groups Durable snapshots under one observation and preserves iterator values', async () => {
    const snapshots: TaskSnapshot[] = [
      {
        taskId: 'task-1',
        runId: 'run-1',
        status: 'waiting',
        updatedAt: '2026-01-01T00:00:00.000Z',
        progress: { percent: 50 },
        interaction: {
          id: 'choose-list',
          kind: 'choice',
          prompt: 'Which list?',
          options: [{ id: 'inbox', label: 'Inbox' }],
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      },
      {
        taskId: 'task-1',
        runId: 'run-1',
        status: 'completed',
        updatedAt: '2026-01-01T00:00:01.000Z',
        result: { secret: 'not captured' },
      },
    ];
    const base: RuntimeTransport = {
      request: vi.fn(),
      durableOperation: {
        observe: async function* <TResult>() {
          for (const snapshot of snapshots) yield snapshot as TaskSnapshot<TResult>;
        },
      },
    };
    const diagnostics = createOntahiDiagnostics({
      createId: () => 'observation-1',
    });
    const transport = instrumentRuntimeTransport({
      diagnostics,
      id: 'websocket',
      kind: 'websocket',
      transport: base,
    });
    const received: TaskSnapshot[] = [];

    for await (const snapshot of transport.durableOperation!.observe({
      taskId: 'task-1',
      runId: 'run-1',
    })) {
      received.push(snapshot);
    }

    expect(received).toEqual(snapshots);
    expect(diagnostics.inspect().events).toMatchObject([
      { kind: 'observation.started', observationId: 'observation-1' },
      { kind: 'observation.snapshot', sequence: 1, snapshot: { status: 'waiting' } },
      {
        kind: 'observation.snapshot',
        sequence: 2,
        snapshot: { status: 'completed' },
      },
      { kind: 'observation.settled', outcome: 'completed' },
    ]);
    expect(diagnostics.inspect().events[1]).not.toHaveProperty('snapshot.interaction');
    expect(diagnostics.inspect().events[2]).not.toHaveProperty('snapshot.result');
  });

  it('keeps Event wait and resume identity while payload capture stays opt-in', async () => {
    const snapshot: TaskSnapshot = {
      taskId: 'TodoList.export',
      runId: 'run-1',
      status: 'running',
      updatedAt: '2026-10-14T00:00:02.000Z',
      resumedBy: {
        kind: 'event',
        waitId: 'export:request-1',
        eventId: 'TodoListExportReady',
        eventVersion: 1,
        occurrenceId: 'occurrence-1',
        occurredAt: '2026-10-14T00:00:01.000Z',
        deliveryId: 'delivery-1',
        subscriptionId: 'subscription-1',
        attempt: 1,
        claimId: 'claim-1',
        consumerId: 'worker-1',
        leaseExpiresAt: '2026-10-14T00:01:01.000Z',
        ingress: {
          provider: 'fixture-worker',
          receivedAt: '2026-10-14T00:00:01.000Z',
          event: 'export.ready',
          deliveryId: 'external-delivery-1',
        },
      },
    };
    const diagnostics = createOntahiDiagnostics({ createId: () => 'observation-1' });
    const transport = instrumentRuntimeTransport({
      diagnostics,
      id: 'websocket',
      kind: 'websocket',
      transport: {
        request: vi.fn(),
        durableOperation: {
          observe: async function* <TResult>(_run: TaskRunIdentity) {
            yield snapshot as TaskSnapshot<TResult>;
          },
        },
      },
    });

    for await (const _snapshot of transport.durableOperation!.observe(snapshot)) {
      // Consume the observation so diagnostics receives the resume evidence.
    }

    expect(diagnostics.inspect().events[1]).toMatchObject({
      kind: 'observation.snapshot',
      snapshot: {
        status: 'running',
        resumedBy: {
          eventId: 'TodoListExportReady',
          occurrenceId: 'occurrence-1',
          claimId: 'claim-1',
          ingress: { provider: 'fixture-worker' },
        },
      },
    });
  });

  it('projects Event wait correlation and optional timing only when present', async () => {
    const run = { taskId: 'TodoList.export', runId: 'run-1' };
    const snapshots: TaskSnapshot[] = [
      {
        ...run,
        status: 'waiting',
        updatedAt: '2026-10-14T00:00:00.000Z',
        waitingOn: {
          id: 'export:request-1',
          kind: 'event',
          eventId: 'TodoListExportReady',
          eventVersion: 1,
          correlation: { requestId: 'request-1' },
          createdAt: '2026-10-14T00:00:00.000Z',
          timeoutAt: '2026-10-14T00:05:00.000Z',
        },
      },
      {
        ...run,
        status: 'waiting',
        updatedAt: '2026-10-14T00:00:01.000Z',
        waitingOn: {
          id: 'export:any',
          kind: 'event',
          eventId: 'TodoListExportReady',
          eventVersion: 1,
          createdAt: '2026-10-14T00:00:01.000Z',
        },
      },
    ];
    const diagnostics = createOntahiDiagnostics({
      capturePayloads: true,
      redact: value => value,
      createId: () => 'observation-1',
    });
    const transport = instrumentRuntimeTransport({
      diagnostics,
      id: 'websocket',
      kind: 'websocket',
      transport: {
        request: vi.fn(),
        durableOperation: {
          observe: async function* <TResult>(_run: TaskRunIdentity) {
            for (const snapshot of snapshots) yield snapshot as TaskSnapshot<TResult>;
          },
        },
      },
    });

    for await (const _snapshot of transport.durableOperation!.observe(run)) {
      // Consume both snapshots so diagnostics projects each wait variant.
    }

    expect(diagnostics.inspect().events).toMatchObject([
      { kind: 'observation.started' },
      {
        kind: 'observation.snapshot',
        snapshot: {
          waitingOn: {
            correlation: { requestId: 'request-1' },
            timeoutAt: '2026-10-14T00:05:00.000Z',
          },
        },
      },
      {
        kind: 'observation.snapshot',
        snapshot: { waitingOn: { id: 'export:any' } },
      },
      { kind: 'observation.settled' },
    ]);
    expect(diagnostics.inspect().events[2]).not.toHaveProperty('snapshot.waitingOn.correlation');
    expect(diagnostics.inspect().events[2]).not.toHaveProperty('snapshot.waitingOn.timeoutAt');
  });

  it('captures pending Durable interactions when diagnostic payload capture is enabled', async () => {
    const snapshot: TaskSnapshot = {
      taskId: 'task-1',
      runId: 'run-1',
      status: 'waiting',
      updatedAt: '2026-01-01T00:00:00.000Z',
      interaction: {
        id: 'choose-list',
        kind: 'choice',
        prompt: 'Which list?',
        options: [{ id: 'inbox', label: 'Inbox' }],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    };
    const diagnostics = createOntahiDiagnostics({
      capturePayloads: true,
      redact: value => value,
      createId: () => 'observation-1',
    });
    const transport = instrumentRuntimeTransport({
      diagnostics,
      id: 'websocket',
      kind: 'websocket',
      transport: {
        request: vi.fn(),
        durableOperation: {
          observe: async function* <TResult>(_run: TaskRunIdentity) {
            yield snapshot as TaskSnapshot<TResult>;
          },
        },
      },
    });

    for await (const _snapshot of transport.durableOperation!.observe({
      taskId: snapshot.taskId,
      runId: snapshot.runId,
    })) {
      // Consume the observation so diagnostics receives the pending interaction.
    }

    expect(diagnostics.inspect().events[1]).toMatchObject({
      kind: 'observation.snapshot',
      snapshot: {
        interaction: {
          id: 'choose-list',
          kind: 'choice',
          prompt: 'Which list?',
          options: [{ id: 'inbox', label: 'Inbox' }],
        },
      },
    });
  });

  it('retains an arbitrary redacted interaction as diagnostic payload', async () => {
    const snapshot: TaskSnapshot = {
      taskId: 'task-1',
      runId: 'run-1',
      status: 'waiting',
      updatedAt: '2026-01-01T00:00:00.000Z',
      interaction: {
        id: 'choose-list',
        kind: 'choice',
        prompt: 'Which list?',
        options: [{ id: 'inbox', label: 'Inbox' }],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    };
    const diagnostics = createOntahiDiagnostics({
      capturePayloads: true,
      redact: value =>
        typeof value === 'object' && value !== null && 'id' in value && value.id === 'choose-list'
          ? '[redacted interaction]'
          : value,
      createId: () => 'observation-1',
    });
    const transport = instrumentRuntimeTransport({
      diagnostics,
      id: 'websocket',
      kind: 'websocket',
      transport: {
        request: vi.fn(),
        durableOperation: {
          observe: async function* <TResult>(_run: TaskRunIdentity) {
            yield snapshot as TaskSnapshot<TResult>;
          },
        },
      },
    });

    for await (const _snapshot of transport.durableOperation!.observe(snapshot)) {
      // Consume the observation so diagnostics receives the redacted interaction.
    }

    expect(diagnostics.inspect().events[1]).toMatchObject({
      kind: 'observation.snapshot',
      snapshot: { interaction: '[redacted interaction]' },
    });
  });

  it('keeps Event causal identity without payload capture and redacts observation errors', async () => {
    const diagnostics = createOntahiDiagnostics({
      capturePayloads: true,
      redact: value =>
        typeof value === 'object' && value !== null && 'message' in value
          ? { message: '[redacted]' }
          : undefined,
      createId: () => 'events-1',
    });
    const delivery = {
      kind: 'event-delivery' as const,
      deliveryId: 'delivery-1',
      subscriptionId: 'subscription-1',
      attempt: 1 as const,
      occurrence: {
        kind: 'event-occurrence' as const,
        occurrenceId: 'occurrence-1',
        eventId: 'TodoListCompleted',
        eventVersion: 1,
        occurredAt: '2026-10-12T00:00:00.000Z',
        payload: { secret: true },
        causation: {
          kind: 'operation' as const,
          scope: 'TodoList.completeAll',
          taskRun: { taskId: 'TodoList.completeAll', runId: 'run-1' },
        },
      },
    };
    const transport = instrumentRuntimeTransport({
      diagnostics,
      id: 'websocket',
      kind: 'websocket',
      transport: {
        request: vi.fn(),
        events: {
          observe: async function* () {
            yield delivery;
            throw new Error('secret failure');
          },
        },
      } as RuntimeTransport,
    });

    await expect(async () => {
      for await (const _delivery of transport.events!.observe({
        id: 'TodoListCompleted',
        version: 1,
      } as never)) {
        /* consume */
      }
    }).rejects.toThrow('secret failure');

    expect(diagnostics.inspect().events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'event-observation.delivery',
          occurrenceId: 'occurrence-1',
          taskRun: { taskId: 'TodoList.completeAll', runId: 'run-1' },
        }),
        expect.objectContaining({
          kind: 'event-observation.settled',
          error: { message: '[redacted]' },
        }),
      ]),
    );
  });

  it('preserves and delegates configurable routing capabilities', () => {
    const base = createRuntimeTransportRouter({
      transports: {
        http: { request: vi.fn() },
        websocket: { request: vi.fn() },
      },
      routing: { 'graph.read': 'http' },
    });
    const transport = instrumentRuntimeTransport({
      diagnostics: createOntahiDiagnostics(),
      id: 'runtime',
      kind: 'router',
      transport: base,
    });
    const listener = vi.fn();
    transport.routing.subscribe(listener);

    transport.routing.configure('graph.read', 'websocket');

    expect(transport.routing.inspect()).toBe(base.routing.inspect());
    expect(transport.routing.inspect().assignments['graph.read']).toBe('websocket');
    expect(listener).toHaveBeenCalledOnce();
  });
});
