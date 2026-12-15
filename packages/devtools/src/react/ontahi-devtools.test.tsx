import {
  createGraphClientCache,
  defineClientApplication,
  defineClientEntity,
  entity,
  field,
} from '@ontahi/core';
import type { TaskRunIdentity, TaskSnapshot } from '@ontahi/core/runtime/contracts';
import {
  createRuntimeTransportRouter,
  createRuntimeProtocolRequest,
  createRuntimeProtocolResponse,
  RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY,
  type RuntimeProtocolRequestEnvelope,
} from '@ontahi/core/runtime/protocol';
import { OntahiGraphProvider } from '@ontahi/react/graph';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createOntahiDiagnostics } from '../diagnostics.js';
import { instrumentRuntimeTransport } from '../instrument-runtime-transport.js';

import { withConsoleMetadata } from './console-transport.test-support.js';
import { OntahiDevtools } from './ontahi-devtools.js';

const uiTestTimeoutMs = 15_000;
const originalRangeGetClientRects = Range.prototype.getClientRects;

beforeAll(() => {
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value: () => [] as unknown as DOMRectList,
  });
});

afterAll(() => {
  if (originalRangeGetClientRects) {
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value: originalRangeGetClientRects,
    });
  } else {
    Reflect.deleteProperty(Range.prototype, 'getClientRects');
  }
});

describe('OntahiDevtools', () => {
  it('shows authorized placement in Activity without capturing Operation payloads', async () => {
    const diagnostics = createOntahiDiagnostics({ requestExecutionPlacement: true });
    const request = vi.fn(async (envelope: RuntimeProtocolRequestEnvelope) =>
      createRuntimeProtocolResponse(
        envelope,
        { kind: 'invocation-result', result: { ok: true, value: 'private payload' } },
        {
          placement: {
            decisions: [
              {
                requestId: envelope.id,
                operationId: 'Submission.submit',
                source: 'default',
                targetId: 'main',
                transport: 'in-process',
                observedRuntimeId: 'main-1',
                outcome: 'completed',
              },
              {
                requestId: 'evaluation',
                operationId: 'Submission.evaluate',
                source: 'explicit',
                targetId: 'compute',
                transport: 'message-port',
                outcome: 'operation-failed',
              },
              {
                requestId: 'queue',
                operationId: 'Submission.enqueue',
                source: 'default',
                targetId: 'queue',
                outcome: 'response-received',
              },
            ],
          },
        },
      ),
    );
    const runtimeTransport = instrumentRuntimeTransport({
      diagnostics,
      id: 'classroom',
      kind: 'in-process',
      transport: { request },
    });
    await runtimeTransport.request(
      createRuntimeProtocolRequest({
        id: 'submission',
        family: 'operation',
        body: { version: 1, kind: 'invoke', operationId: 'Submission.submit', input: {} },
      }),
    );
    expect(request.mock.calls[0]?.[0].accepts).toContain(
      RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY,
    );
    const settled = diagnostics.inspect().events.find(event => event.kind === 'exchange.settled');
    expect(settled?.response?.body).toBeUndefined();

    const view = render(<OntahiDevtools diagnostics={diagnostics} initiallyOpen />);
    const placement = within(screen.getByRole('region', { name: 'Execution placement' }));
    expect(placement.getByText('Submission.submit')).toBeTruthy();
    expect(placement.getByText('Runtime main-1')).toBeTruthy();
    expect(placement.getByText('Submission.evaluate')).toBeTruthy();
    expect(placement.getByText('Explicit → compute')).toBeTruthy();
    expect(placement.getAllByText('Runtime unobserved')).toHaveLength(2);
    expect(placement.getByText('Response received')).toBeTruthy();
    expect(screen.queryByText('private payload')).toBeNull();
    view.unmount();
  });

  it('discovers transport, cache, identity, and Entities from its Graph Provider', () => {
    const diagnostics = createOntahiDiagnostics();
    const runtimeTransport = instrumentRuntimeTransport({
      diagnostics,
      id: 'http',
      kind: 'fetch',
      transport: { request: vi.fn() },
    });
    const TodoItem = defineClientEntity(entity('TodoItem', { id: field.id() }));
    const application = defineClientApplication({ entities: [TodoItem] });

    const rendered = render(
      <OntahiGraphProvider
        runtime={{ name: 'test-runtime' }}
        identity={{ principal: null, cacheScope: 'test-session' }}
        client={{ application, clientCache: createGraphClientCache(), runtimeTransport }}
      >
        <OntahiDevtools initiallyOpen />
      </OntahiGraphProvider>,
    );

    expect(screen.getByRole('button', { name: 'Console' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cache' })).toBeTruthy();
    rendered.unmount();
  });

  it('allows the discovered Console to be disabled explicitly', () => {
    const diagnostics = createOntahiDiagnostics();
    const runtimeTransport = instrumentRuntimeTransport({
      diagnostics,
      id: 'http',
      kind: 'fetch',
      transport: { request: vi.fn() },
    });
    const TodoItem = defineClientEntity(entity('TodoItem', { id: field.id() }));

    const rendered = render(
      <OntahiGraphProvider
        runtime={{ name: 'test-runtime' }}
        client={{
          application: defineClientApplication({ entities: [TodoItem] }),
          runtimeTransport,
        }}
      >
        <OntahiDevtools console={false} initiallyOpen />
      </OntahiGraphProvider>,
    );

    expect(screen.queryByRole('button', { name: 'Console' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Activity/ })).toBeTruthy();
    rendered.unmount();
  });

  it('discovers diagnostics associated with its Runtime Transport', async () => {
    const diagnostics = createOntahiDiagnostics();
    const runtimeTransport = instrumentRuntimeTransport({
      diagnostics,
      id: 'http',
      kind: 'fetch',
      transport: { request: vi.fn() },
    });

    const rendered = render(<OntahiDevtools runtimeTransport={runtimeTransport} />);

    expect(screen.getByRole('button', { name: 'Open Ontahí Devtools' })).toBeTruthy();
    rendered.unmount();
  });

  it('stays unmounted when its Runtime Transport has diagnostics disabled', () => {
    const rendered = render(<OntahiDevtools runtimeTransport={{ request: vi.fn() }} />);

    expect(screen.queryByRole('button', { name: 'Open Ontahí Devtools' })).toBeNull();
    rendered.unmount();
  });

  it(
    'leads with application intent and separates visual, body, and envelope detail',
    async () => {
      const diagnostics = createOntahiDiagnostics({
        capturePayloads: true,
        redact: value => value,
      });
      const runtimeRequest = createRuntimeProtocolRequest({
        id: 'read-1',
        family: 'graph.read',
        body: {
          version: 1,
          kind: 'graph-read',
          mode: 'run',
          selection: {
            kind: 'selection',
            entityName: 'TodoItem',
            expression: { kind: 'all' },
          },
          view: {
            version: 1,
            kind: 'entity-view',
            name: 'TodoItemListItem',
            entity: 'TodoItem',
            fields: {
              id: { kind: 'field-view', field: 'id' },
              title: { kind: 'field-view', field: 'title' },
              tags: {
                kind: 'relation-view',
                relation: 'TodoItem.tags',
                view: {
                  kind: 'view-node',
                  entity: 'Tag',
                  fields: { name: { kind: 'field-view', field: 'name' } },
                },
              },
            },
          },
          orderBy: [{ fieldName: 'title', direction: 'asc' }],
        },
      });
      const transport = instrumentRuntimeTransport({
        diagnostics,
        id: 'http',
        kind: 'fetch',
        transport: {
          request: vi.fn().mockResolvedValue(
            createRuntimeProtocolResponse(runtimeRequest, {
              kind: 'graph-read-result',
              value: [{ id: 'todo-1', title: 'Try Devtools', tags: ['Work'] }],
            }),
          ),
        },
      });
      await transport.request(runtimeRequest);
      render(<OntahiDevtools diagnostics={diagnostics} />);

      const launcher = screen.getByRole('button', { name: 'Open Ontahí Devtools' });
      expect(launcher.querySelector('svg')).toBeTruthy();
      expect(launcher.textContent).toBe('');
      fireEvent.click(launcher);
      expect(screen.getByRole('complementary', { name: 'Ontahí Devtools' })).toBeTruthy();
      expect(
        screen.getAllByText('TodoItem.all · orderBy title asc · as TodoItemListItem'),
      ).toHaveLength(3);
      expect(screen.getAllByText('graph.read')).toHaveLength(2);
      expect(screen.getByText('success')).toBeTruthy();
      expect(screen.getByText('tags.name')).toBeTruthy();
      expect(screen.getByText('Try Devtools')).toBeTruthy();

      const requestDetail = screen.getByRole('region', { name: 'Request detail' });
      fireEvent.click(within(requestDetail).getByRole('button', { name: 'JSON' }));
      expect(requestDetail.querySelector('[role="tree"]')?.textContent).toContain(
        '"kind":"graph-read"',
      );
      fireEvent.click(within(requestDetail).getByRole('button', { name: 'Envelope' }));
      expect(requestDetail.querySelector('[role="tree"]')?.textContent).toContain(
        '"protocol":"ontahi.runtime"',
      );

      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(globalThis.navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });
      fireEvent.click(within(requestDetail).getByRole('button', { name: 'Copy Request JSON' }));
      expect(writeText).toHaveBeenCalledOnce();

      fireEvent.change(screen.getByRole('searchbox', { name: 'Filter diagnostics' }), {
        target: { value: 'operation' },
      });
      expect(screen.getByText(/Run an Ontahí query/)).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'Selected diagnostic detail' })).toBeNull();
      fireEvent.change(screen.getByRole('searchbox', { name: 'Filter diagnostics' }), {
        target: { value: '' },
      });

      fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
      expect(screen.getByText(/Run an Ontahí query/)).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Close Devtools' }));
      expect(screen.getByRole('button', { name: 'Open Ontahí Devtools' })).toBeTruthy();
    },
    uiTestTimeoutMs,
  );

  it(
    'docks to the viewport and allows its height to be resized',
    () => {
      const diagnostics = createOntahiDiagnostics();
      render(<OntahiDevtools diagnostics={diagnostics} initiallyOpen />);

      const panel = screen.getByRole('complementary', { name: 'Ontahí Devtools' });
      expect(panel.style.left).toBe('0px');
      expect(panel.style.right).toBe('0px');
      expect(panel.style.bottom).toBe('0px');
      expect(panel.style.width).toBe('100%');
      expect(panel.style.height).toBe('360px');

      const resizer = screen.getByRole('separator', { name: 'Resize Devtools' });
      expect(resizer.getAttribute('aria-valuenow')).toBe('360');
      fireEvent.keyDown(resizer, { key: 'ArrowUp' });
      expect(panel.style.height).toBe('392px');
      expect(resizer.getAttribute('aria-valuenow')).toBe('392');
      fireEvent.keyDown(resizer, { key: 'ArrowDown' });
      expect(panel.style.height).toBe('360px');

      fireEvent.pointerDown(resizer, { button: 0, pointerId: 1, clientY: 360 });
      fireEvent.pointerMove(resizer, { pointerId: 1, clientY: 320 });
      expect(panel.style.height).toBe('400px');
      fireEvent.pointerUp(resizer, { pointerId: 1, clientY: 320 });
      fireEvent.click(screen.getByRole('button', { name: 'Close Devtools' }));
    },
    uiTestTimeoutMs,
  );

  it(
    'owns a generic Settings view for configurable Runtime transports',
    () => {
      const diagnostics = createOntahiDiagnostics();
      const runtimeTransport = createRuntimeTransportRouter({
        transports: {
          http: { request: vi.fn() },
          websocket: { request: vi.fn() },
        },
        routing: { 'graph.read': 'http' },
      });
      render(
        <OntahiDevtools
          diagnostics={diagnostics}
          initiallyOpen
          runtimeTransport={runtimeTransport}
        />,
      );

      expect(screen.getByRole('region', { name: 'Runtime traffic' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
      expect(screen.getByRole('region', { name: 'Devtools settings' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Transport' }));
      expect(screen.getByRole('combobox', { name: 'Transport for graph reads' })).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'Runtime traffic' })).toBeNull();

      fireEvent.click(screen.getByRole('combobox', { name: 'Transport for graph reads' }));
      fireEvent.click(screen.getByRole('option', { name: 'WebSocket' }));
      expect(runtimeTransport.routing.inspect().assignments['graph.read']).toBe('websocket');

      fireEvent.click(screen.getByRole('button', { name: /Activity/ }));
      expect(screen.getByRole('region', { name: 'Runtime traffic' })).toBeTruthy();
    },
    uiTestTimeoutMs,
  );

  it(
    'discovers variants in their own settings section through Runtime Protocol',
    async () => {
      const request = vi.fn(async (envelope: RuntimeProtocolRequestEnvelope) =>
        createRuntimeProtocolResponse(envelope, {
          kind: 'variant-catalogs',
          catalogs: [
            {
              operationId: 'Task.recommend',
              defaultVariant: 'base',
              options: [
                { id: 'base', label: 'Base' },
                { id: 'scheduled', label: 'Scheduled' },
              ],
            },
          ],
        }),
      );
      const ui = render(
        <OntahiDevtools
          diagnostics={createOntahiDiagnostics()}
          initiallyOpen
          runtimeTransport={{ request }}
          applicationSettings={<p>Sample application setting</p>}
        />,
      );
      const panel = within(ui.container);
      fireEvent.click(panel.getByRole('button', { name: 'Settings' }));
      expect(panel.getByText('Sample application setting')).toBeTruthy();
      expect(request).not.toHaveBeenCalled();
      fireEvent.click(panel.getByRole('button', { name: 'Variants' }));
      const choice = await panel.findByRole('combobox', { name: 'Task.recommend' });
      expect(panel.queryByText('Sample application setting')).toBeNull();
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({
          family: 'runtime.variants',
          body: { version: 1, kind: 'list' },
        }),
      );
      fireEvent.keyDown(choice, { key: 'ArrowDown' });
      fireEvent.keyDown(choice, { key: 'End' });
      fireEvent.keyDown(choice, { key: 'Enter' });
      expect(choice.textContent).toBe('Scheduled');
      fireEvent.click(choice);
      expect(panel.getByRole('option', { name: /Scheduled/i }).getAttribute('aria-selected')).toBe(
        'true',
      );
      fireEvent.keyDown(choice, { key: 'Escape' });
      expect(panel.queryByRole('listbox')).toBeNull();
      fireEvent.click(panel.getByRole('button', { name: 'Application' }));
      fireEvent.click(panel.getByRole('button', { name: 'Variants' }));
      const reopenedChoice = await panel.findByRole('combobox', { name: 'Task.recommend' });
      expect(reopenedChoice.textContent).toBe('Scheduled');
      fireEvent.click(reopenedChoice);
      const defaultOption = panel.getByRole('option', { name: /default/i });
      fireEvent.click(defaultOption);
      expect(reopenedChoice.textContent).toMatch(/default/i);
      expect(document.activeElement).toBe(reopenedChoice);
    },
    uiTestTimeoutMs,
  );

  it(
    'executes a keyword-free Selection expression from the Console through Runtime Transport',
    async () => {
      const diagnostics = createOntahiDiagnostics({
        capturePayloads: true,
        redact: value => value,
      });
      const TodoItem = entity('TodoItem', {
        id: field.id(),
        title: field.string(),
        completed: field.boolean(),
      });
      const request = vi.fn().mockImplementation(async (envelope: RuntimeProtocolRequestEnvelope) =>
        createRuntimeProtocolResponse(envelope, {
          kind: 'graph-read-result',
          value: [{ id: 'todo-1', title: 'Try semantic Console', completed: false }],
        }),
      );
      const runtimeTransport = instrumentRuntimeTransport({
        diagnostics,
        id: 'http',
        kind: 'fetch',
        transport: withConsoleMetadata(request),
      });

      render(
        <OntahiDevtools
          console={{
            entities: [TodoItem],
            initialDocument: 'TodoItem.where(completed = false).limit(2).many()',
          }}
          diagnostics={diagnostics}
          initiallyOpen
          runtimeTransport={runtimeTransport}
        />,
      );

      const panel = within(
        screen.getAllByRole('complementary', { name: 'Ontahí Devtools' }).slice(-1)[0]!,
      );
      fireEvent.click(panel.getByRole('button', { name: 'Console' }));
      expect(panel.getByRole('textbox', { name: 'Ontahí Console expression' })).toBeTruthy();
      const completedValue = panel.getByRole('combobox', {
        name: 'Value for TodoItem.completed',
      }) as HTMLSelectElement;
      expect(completedValue.value).toBe('false');
      expect(panel.getByText('TodoItem · graph.read · limit 2')).toBeTruthy();
      fireEvent.change(completedValue, { target: { value: 'true' } });
      fireEvent.click(panel.getByRole('button', { name: 'Run' }));

      expect(await panel.findByRole('table')).toBeTruthy();
      expect(panel.getByText('Try semantic Console')).toBeTruthy();
      expect(panel.getByRole('button', { name: 'Visual' }).getAttribute('aria-pressed')).toBe(
        'true',
      );
      fireEvent.click(panel.getByRole('button', { name: 'JSON' }));
      expect(await panel.findByText('\"Try semantic Console\"')).toBeTruthy();
      expect(request).toHaveBeenCalledOnce();
      expect(request.mock.calls[0]?.[0]).toMatchObject({
        family: 'graph.read',
        body: {
          version: 1,
          kind: 'graph-read',
          mode: 'run',
          selection: {
            kind: 'selection',
            entityName: 'TodoItem',
            expression: {
              kind: 'predicate',
              fieldName: 'completed',
              operator: 'eq',
              value: true,
            },
          },
          orderBy: [],
          limit: 2,
          cardinality: 'many',
        },
      });

      fireEvent.click(panel.getByRole('button', { name: /Activity/ }));
      expect(await panel.findAllByText('graph.read')).not.toHaveLength(0);
      fireEvent.click(panel.getByRole('button', { name: 'Close Devtools' }));
    },
    uiTestTimeoutMs,
  );

  it(
    'executes a Console count and renders its scalar result',
    async () => {
      const diagnostics = createOntahiDiagnostics();
      const Tag = entity('Tag', {
        id: field.id(),
        name: field.string(),
      });
      const request = vi.fn().mockImplementation(async (envelope: RuntimeProtocolRequestEnvelope) =>
        createRuntimeProtocolResponse(envelope, {
          kind: 'graph-read-result',
          value: 3,
        }),
      );
      const runtimeTransport = instrumentRuntimeTransport({
        diagnostics,
        id: 'http',
        kind: 'fetch',
        transport: withConsoleMetadata(request),
      });

      render(
        <OntahiDevtools
          console={{ entities: [Tag], initialDocument: 'Tag.count()' }}
          diagnostics={diagnostics}
          initiallyOpen
          runtimeTransport={runtimeTransport}
        />,
      );

      const panel = within(
        screen.getAllByRole('complementary', { name: 'Ontahí Devtools' }).slice(-1)[0]!,
      );
      fireEvent.click(panel.getByRole('button', { name: 'Console' }));
      expect(panel.getByText('Tag · graph.read · count')).toBeTruthy();
      fireEvent.click(panel.getByRole('button', { name: 'Run' }));

      expect(await within(panel.getByLabelText('Console result')).findByText('3')).toBeTruthy();
      expect(request).toHaveBeenCalledOnce();
      expect(request.mock.calls[0]?.[0]).toMatchObject({
        family: 'graph.read',
        body: {
          version: 1,
          kind: 'graph-read',
          mode: 'count',
          selection: {
            kind: 'selection',
            entityName: 'Tag',
            expression: { kind: 'all' },
          },
          orderBy: [],
        },
      });
      expect(request.mock.calls[0]?.[0].body).not.toHaveProperty('limit');
      expect(request.mock.calls[0]?.[0].body).not.toHaveProperty('cardinality');
      fireEvent.click(panel.getByRole('button', { name: 'Close Devtools' }));
    },
    uiTestTimeoutMs,
  );

  it(
    'executes an exact-one Console read and renders its single result',
    async () => {
      const diagnostics = createOntahiDiagnostics({
        capturePayloads: true,
        redact: value => value,
      });
      const TodoItem = entity('TodoItem', {
        id: field.id(),
        title: field.string(),
      });
      const request = vi
        .fn()
        .mockImplementationOnce(async (envelope: RuntimeProtocolRequestEnvelope) =>
          createRuntimeProtocolResponse(envelope, {
            kind: 'graph-read-result',
            value: { id: 'todo-1', title: 'One semantic result' },
          }),
        )
        .mockImplementationOnce(async (envelope: RuntimeProtocolRequestEnvelope) =>
          createRuntimeProtocolResponse(envelope, {
            kind: 'protocol-error',
            error: {
              code: 'cardinality_mismatch',
              message:
                'Expected exactly one TodoItem, but the Selection resolved to zero or multiple results.',
            },
          }),
        );
      const runtimeTransport = instrumentRuntimeTransport({
        diagnostics,
        id: 'http',
        kind: 'fetch',
        transport: withConsoleMetadata(request),
      });

      render(
        <OntahiDevtools
          console={{
            entities: [TodoItem],
            initialDocument: 'TodoItem.one()',
          }}
          diagnostics={diagnostics}
          initiallyOpen
          runtimeTransport={runtimeTransport}
        />,
      );

      const panel = within(
        screen.getAllByRole('complementary', { name: 'Ontahí Devtools' }).slice(-1)[0]!,
      );
      fireEvent.click(panel.getByRole('button', { name: 'Console' }));
      fireEvent.click(panel.getByRole('button', { name: 'Run' }));

      expect(await panel.findByText('One semantic result')).toBeTruthy();
      expect(request.mock.calls[0]?.[0]).toMatchObject({
        family: 'graph.read',
        body: {
          mode: 'get',
          cardinality: 'one',
          selection: {
            entityName: 'TodoItem',
            expression: {
              kind: 'all',
            },
          },
        },
      });
      fireEvent.click(panel.getByRole('button', { name: 'JSON' }));
      expect(await panel.findByText('"One semantic result"')).toBeTruthy();
      fireEvent.click(panel.getByRole('button', { name: 'Run' }));
      expect((await panel.findByRole('alert')).textContent).toBe(
        'Expected exactly one TodoItem, but the Selection resolved to zero or multiple results.',
      );
      fireEvent.click(panel.getByRole('button', { name: 'Close Devtools' }));
    },
    uiTestTimeoutMs,
  );

  it(
    'presents an Operation as a remote method invocation',
    async () => {
      const diagnostics = createOntahiDiagnostics({
        capturePayloads: true,
        redact: value => value,
      });
      const runtimeRequest = createRuntimeProtocolRequest({
        id: 'operation-1',
        family: 'operation',
        body: {
          version: 1,
          kind: 'invoke',
          operationId: 'TodoItem.createItem',
          input: {
            list: {
              kind: 'entity-ref',
              entityName: 'TodoList',
              locator: { id: 'list-later' },
            },
            title: 'nuevo item',
          },
        },
      });
      const transport = instrumentRuntimeTransport({
        diagnostics,
        id: 'websocket',
        kind: 'websocket',
        transport: {
          request: vi.fn().mockResolvedValue(
            createRuntimeProtocolResponse(runtimeRequest, {
              kind: 'invocation-result',
              result: {
                ok: true,
                kind: 'success',
                value: {
                  id: 'todo-new',
                  list: {
                    kind: 'entity-ref',
                    entityName: 'TodoList',
                    locator: { id: 'list-later' },
                  },
                  title: 'nuevo item',
                  completed: false,
                },
              },
            }),
          ),
        },
      });
      await transport.request(runtimeRequest);

      render(<OntahiDevtools diagnostics={diagnostics} initiallyOpen />);

      expect(
        screen.getByRole('button', { name: 'TodoItem.createItem() websocket success' }),
      ).toBeTruthy();
      expect(screen.queryByText('TodoItem.createItem.invoke')).toBeNull();

      const request = within(screen.getByRole('region', { name: 'Request detail' }));
      const response = within(screen.getByRole('region', { name: 'Response detail' }));
      expect(request.getByText('Input')).toBeTruthy();
      expect(request.getByText('list-later')).toBeTruthy();
      expect(request.getByText('nuevo item')).toBeTruthy();
      expect(request.queryByText('entity-ref')).toBeNull();
      expect(request.queryByText('operationId')).toBeNull();
      expect(response.getByText('Returned value')).toBeTruthy();
      expect(response.getByText('todo-new')).toBeTruthy();
      expect(response.queryByText('invocation-result')).toBeNull();
      expect(response.queryByText('ok')).toBeNull();

      fireEvent.click(request.getByRole('button', { name: 'JSON' }));
      expect(request.getByRole('button', { name: 'Copy Request JSON' })).toBeTruthy();
      expect(request.getByText(/"operationId"/)).toBeTruthy();
      expect(request.getByText(/"entity-ref"/)).toBeTruthy();
    },
    uiTestTimeoutMs,
  );

  it(
    'correlates Operation progress into the unified Activity detail',
    async () => {
      let observationCount = 0;
      const diagnostics = createOntahiDiagnostics({
        capturePayloads: true,
        requestExecutionPlacement: true,
        redact: value => value,
        createId: () => `observation-${++observationCount}`,
        projectDurableText: snapshot => ({
          id: snapshot.updatedAt,
          text:
            snapshot.progress?.phase === 'preparing'
              ? 'Before reconnecting'
              : snapshot.status === 'completed'
                ? 'Finished\nwith a second line'
                : 'Starting',
        }),
      });
      const runtimeRequest = createRuntimeProtocolRequest({
        id: 'complete-all-1',
        family: 'operation',
        body: {
          version: 1,
          kind: 'invoke',
          operationId: 'TodoList.completeAll',
          input: { listId: 'list-1' },
        },
      });
      const snapshots: TaskSnapshot[] = [
        {
          taskId: 'TodoList.completeAll',
          runId: 'run-1',
          status: 'running',
          updatedAt: '2026-01-01T00:00:00.000Z',
          progress: {
            phase: 'updating',
            message: 'Updating todos',
            percent: 50,
            resourceEvidence: {
              visibility: 'summary',
              resources: [
                {
                  kind: 'model',
                  resourceId: 'model',
                  attempts: 1,
                  inputTokens: 120,
                  outputTokens: 30,
                },
              ],
            },
          },
        },
        {
          taskId: 'TodoList.completeAll',
          runId: 'run-1',
          status: 'completed',
          updatedAt: '2026-01-01T00:00:01.000Z',
          completedAt: '2026-01-01T00:00:01.000Z',
          progress: {
            phase: 'updating',
            percent: 100,
            resourceEvidence: {
              visibility: 'summary',
              resources: [
                {
                  kind: 'model',
                  resourceId: 'model',
                  attempts: 2,
                  reportedAttempts: 2,
                  inputTokens: 195,
                  outputTokens: 55,
                  totalTokens: 250,
                },
              ],
            },
          },
          result: { completed: 3 },
          executionMetadata: {
            mutationCommitId: 'commit-complete-all',
            committedMutations: { precision: 'intensional', mutations: [] },
          },
        },
      ];
      const transport = instrumentRuntimeTransport({
        diagnostics,
        id: 'websocket',
        kind: 'websocket',
        transport: {
          request: vi.fn().mockResolvedValue(
            createRuntimeProtocolResponse(
              runtimeRequest,
              {
                kind: 'invocation-result',
                result: {
                  ok: true,
                  kind: 'success',
                  value: {
                    taskId: 'TodoList.completeAll',
                    runId: 'run-1',
                    status: 'queued',
                  },
                },
              },
              { placement: { observedRuntimeId: 'observed-worker' } },
            ),
          ),
          durableOperation: {
            observe: async function* <TResult>(run: TaskRunIdentity) {
              if (observationCount === 1) {
                yield {
                  ...run,
                  status: 'running',
                  updatedAt: '2025-12-31T23:59:59.000Z',
                  progress: { phase: 'preparing' },
                } as TaskSnapshot<TResult>;
                return;
              }
              for (const snapshot of snapshots) yield snapshot as TaskSnapshot<TResult>;
            },
          },
        },
      });

      await transport.request(runtimeRequest);
      for (let observation = 0; observation < 2; observation++) {
        for await (const _snapshot of transport.durableOperation.observe({
          taskId: 'TodoList.completeAll',
          runId: 'run-1',
        })) {
          // Consume the interrupted observation and its replacement.
        }
      }
      render(<OntahiDevtools diagnostics={diagnostics} initiallyOpen />);

      expect(screen.queryByRole('button', { name: /Durable/ })).toBeNull();
      expect(
        screen.getByRole('button', { name: 'TodoList.completeAll() websocket completed' }),
      ).toBeTruthy();
      expect(screen.getByRole('region', { name: 'Execution placement' }).textContent).toContain(
        'Runtime observed-worker',
      );
      expect(screen.getAllByText('2 updates').length).toBeGreaterThan(0);
      expect(screen.getByText('Run run-1').closest('header')).toBeTruthy();
      expect(screen.getByRole('group', { name: 'Input · 195 tokens' })).toBeTruthy();
      expect(screen.getByRole('group', { name: 'Output · 55 tokens' })).toBeTruthy();
      expect(screen.queryByRole('group', { name: 'Input · 120 tokens' })).toBeNull();
      expect(screen.queryByRole('group', { name: 'Input · 315 tokens' })).toBeNull();
      expect(screen.getByRole('tab', { name: 'Effects 0' }).getAttribute('aria-selected')).toBe(
        'true',
      );
      expect(screen.getByText(/committed application changes/)).toBeTruthy();
      fireEvent.click(screen.getByText('Technical evidence'));
      expect(screen.getByText('mutation commit commit-complete-all')).toBeTruthy();
      fireEvent.click(screen.getByRole('tab', { name: 'Progress 2' }));
      expect(screen.getByText('running · Updating todos')).toBeTruthy();
      const fragments = screen.getAllByLabelText('Incremental response text');
      expect(fragments.map(fragment => fragment.textContent)).toEqual([
        'Before reconnecting',
        'Starting',
        'Finished\nwith a second line',
      ]);
      fireEvent.click(screen.getByRole('checkbox', { name: 'Show incremental text' }));
      expect(screen.queryByLabelText('Incremental response text')).toBeNull();
      expect(screen.getByText('running · Updating todos')).toBeTruthy();
      expect(screen.getByText('completed · updating')).toBeTruthy();
      expect(screen.getByText('update #1 · 50%')).toBeTruthy();
      const timeline = within(screen.getByRole('list', { name: 'Operation progress messages' }));
      expect(timeline.getAllByText('websocket')).toHaveLength(4);
      expect(timeline.getAllByText(/^completed/)).toHaveLength(1);
    },
    uiTestTimeoutMs,
  );

  it(
    'presents and answers a pending approval from Activity',
    async () => {
      const diagnostics = createOntahiDiagnostics({
        capturePayloads: true,
        redact: value => value,
        createId: () => 'approval-observation',
      });
      const run = { taskId: 'TodoItem.deleteFromNamedList', runId: 'run-approval' };
      let finishApproval!: () => void;
      const approvalAnswered = new Promise<void>(resolve => {
        finishApproval = resolve;
      });
      const request = vi.fn(async (envelope: RuntimeProtocolRequestEnvelope) => {
        if (envelope.family === 'operation')
          return createRuntimeProtocolResponse(envelope, {
            kind: 'invocation-result',
            result: { ok: true, kind: 'success', value: { ...run, status: 'queued' } },
          });
        finishApproval();
        return createRuntimeProtocolResponse(envelope, {
          version: 1,
          kind: 'snapshot',
          snapshot: {
            ...run,
            status: 'running',
            updatedAt: '2026-01-01T00:00:01.000Z',
          },
        });
      });
      const transport = instrumentRuntimeTransport({
        diagnostics,
        id: 'websocket',
        kind: 'websocket',
        transport: {
          request,
          durableOperation: {
            observe: async function* <TResult>(_run: TaskRunIdentity) {
              yield {
                ...run,
                status: 'waiting',
                updatedAt: '2026-01-01T00:00:00.000Z',
                interaction: {
                  id: 'approve-delete-items',
                  kind: 'approval',
                  prompt: 'Delete 5 items from “Inbox”?',
                  proposal: {
                    id: 'proposal-1',
                    summary: 'Delete 5 items from “Inbox”.',
                    requests: [{ version: 3, kind: 'graph-command' }],
                  },
                  createdAt: '2026-01-01T00:00:00.000Z',
                },
              } as TaskSnapshot<TResult>;
              await approvalAnswered;
              yield {
                ...run,
                status: 'completed',
                updatedAt: '2026-01-01T00:00:02.000Z',
                completedAt: '2026-01-01T00:00:02.000Z',
                result: { deleted: 5 },
              } as TaskSnapshot<TResult>;
            },
          },
        },
      });
      const invocation = createRuntimeProtocolRequest({
        id: 'delete-items-1',
        family: 'operation',
        body: {
          version: 1,
          kind: 'invoke',
          operationId: run.taskId,
          input: { listName: 'Inbox' },
        },
      });
      await transport.request(invocation);
      const consume = (async () => {
        for await (const _snapshot of transport.durableOperation.observe(run)) {
          // Diagnostics consume the same canonical observation used by the surface.
        }
      })();
      await vi.waitFor(() =>
        expect(
          diagnostics.inspect().events.some(event => event.kind === 'observation.snapshot'),
        ).toBe(true),
      );

      render(
        <OntahiDevtools diagnostics={diagnostics} initiallyOpen runtimeTransport={transport} />,
      );
      expect(screen.getAllByText('approval requested').length).toBeGreaterThan(0);
      expect(
        screen.getAllByText('Approval requested · Delete 5 items from “Inbox”.').length,
      ).toBeGreaterThan(0);
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
      await consume;
      await vi.waitFor(() =>
        expect(
          request.mock.calls.some(
            ([envelope]) =>
              envelope.family === 'durable.operation' &&
              (envelope.body as { response?: { decision?: string } }).response?.decision ===
                'approve',
          ),
        ).toBe(true),
      );
      expect((await screen.findAllByText('completed')).length).toBeGreaterThan(0);
    },
    uiTestTimeoutMs,
  );

  it(
    'resets Interaction response errors when selecting another Operation run',
    async () => {
      let observationSequence = 0;
      const diagnostics = createOntahiDiagnostics({
        capturePayloads: true,
        redact: value => value,
        createId: () => `approval-observation-${++observationSequence}`,
      });
      const runs = [
        { taskId: 'Todo.firstReview', runId: 'run-first' },
        { taskId: 'Todo.secondReview', runId: 'run-second' },
      ] as const;
      const request = vi.fn(async (envelope: RuntimeProtocolRequestEnvelope) =>
        createRuntimeProtocolResponse(envelope, {
          kind: 'protocol-error',
          error: { code: 'inspection_unavailable', message: 'Approval is no longer available.' },
        }),
      );
      const transport = instrumentRuntimeTransport({
        diagnostics,
        id: 'websocket',
        kind: 'websocket',
        transport: {
          request,
          durableOperation: {
            observe: async function* <TResult>(run: TaskRunIdentity) {
              yield {
                ...run,
                status: 'waiting',
                updatedAt: '2026-01-01T00:00:00.000Z',
                interaction: {
                  id: 'shared-approval-id',
                  kind: 'approval',
                  prompt: `Approve ${run.runId}?`,
                  proposal: {
                    id: `proposal-${run.runId}`,
                    summary: `Apply ${run.runId}.`,
                    requests: [{ version: 3, kind: 'graph-command' }],
                  },
                  createdAt: '2026-01-01T00:00:00.000Z',
                },
              } as TaskSnapshot<TResult>;
            },
          },
        },
      });
      for (const run of runs) {
        const iterator = transport.durableOperation.observe(run)[Symbol.asyncIterator]();
        await iterator.next();
      }

      const mounted = render(
        <OntahiDevtools diagnostics={diagnostics} initiallyOpen runtimeTransport={transport} />,
      );
      const panel = within(mounted.container).getByRole('complementary', {
        name: 'Ontahí Devtools',
      });
      const panelQueries = within(panel);
      const traffic = within(panelQueries.getByRole('region', { name: 'Runtime traffic' }));
      fireEvent.click(traffic.getByRole('button', { name: /Todo\.secondReview/ }));
      fireEvent.click(panelQueries.getByRole('button', { name: 'Approve' }));
      await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
      expect((await panelQueries.findByRole('alert')).textContent).toContain(
        'Approval is no longer available.',
      );

      fireEvent.click(traffic.getByRole('button', { name: /Todo\.firstReview/ }));
      expect(panelQueries.getByText('Approve run-first?')).toBeTruthy();
      expect(panelQueries.getByRole('button', { name: 'Approve' })).toBeTruthy();
      expect(panelQueries.queryByRole('alert')).toBeNull();
    },
    uiTestTimeoutMs,
  );
});
