import {
  createInMemoryDataGraphStorage,
  query,
  type AnyEntityDefinition,
  type InMemoryDataGraphRuntime,
  type QueryOrView,
} from '@ontahi/core';
import { runBrowserEffect } from '@ontahi/core/runtime/browser';
import {
  notifyInMemoryGraphRestored,
  resolveGraphReadRequest,
  type EntityRefInputResolver,
  type ImmediateOperation,
} from '@ontahi/core/runtime/operation-host';
import {
  createRuntimeProtocolDispatcher,
  createRuntimeProtocolExchange,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import { isJsonValue } from '@ontahi/core/value/json';
import { hasOwn } from '@ontahi/core/value/object';
import { Effect } from 'effect';

import {
  assertBrowserOperation,
  runBrowserDomainOperation,
} from '../execution/domain-operation.js';
import { withUnitOfWork } from '../execution/unit-of-work.js';
import type { BrowserEntityRegistration, BrowserPersistence } from '../storage/contracts.js';

type Graph = Omit<InMemoryDataGraphRuntime, 'observe' | 'transaction'>;
type OperationBindings = Readonly<Record<string, Readonly<Record<string, ImmediateOperation>>>>;
type RunNested = (operation: ImmediateOperation, input: object) => Effect.Effect<unknown, unknown>;
type BrowserApplication = {
  readonly model: readonly {
    readonly definition: AnyEntityDefinition;
    readonly domain: Readonly<
      Record<
        string,
        {
          readonly name: string;
          readonly id: string;
          readonly entityName: string;
          readonly input: ImmediateOperation['input'];
        }
      >
    >;
  }[];
  readonly read: <TParams, TResult>(
    read: QueryOrView<TParams, TResult>,
    params: TParams,
  ) => Promise<TResult | null>;
  readonly dispatch: RuntimeTransport['request'];
  readonly observe: InMemoryDataGraphRuntime['observe'];
};

export const createBrowserApplicationHost = async ({
  entities,
  storage,
  bind,
}: {
  readonly entities: readonly BrowserEntityRegistration[];
  readonly storage?: BrowserPersistence;
  readonly bind: (context: { graph: Graph; runNested: RunNested }) => OperationBindings;
}): Promise<BrowserApplication> => {
  const definitions = entities.map(({ definition }) => definition);
  if (new Set(definitions.map(entity => entity.name)).size !== definitions.length)
    throw new Error('Browser application entity names must be unique');
  const dataset = (await storage?.load(entities)) ?? Object.create(null);
  const storageGraph = createInMemoryDataGraphStorage({ dataset, entities: definitions });
  const graph = storageGraph.createRuntime();
  const resolvers = new WeakMap<AnyEntityDefinition, EntityRefInputResolver>();
  const resolveRef = (entity: AnyEntityDefinition): EntityRefInputResolver => {
    const existing = resolvers.get(entity);
    if (existing) return existing;
    const resolver: EntityRefInputResolver = ref => {
      const fields = Object.entries(ref.locator);
      if (!fields.length || fields.some(([name]) => !hasOwn(entity.fields, name)))
        return Effect.die(new Error(`Unsupported locator for ${entity.name}`));
      const read = fields.reduce(
        (selection, [name, value]) =>
          selection.where(root =>
            (root as unknown as Record<string, { eq(value: unknown): never }>)[name].eq(value),
          ),
        query(entity),
      );
      return graph.get(read, undefined);
    };
    resolvers.set(entity, resolver);
    return resolver;
  };
  const runNested: RunNested = (operation, input) =>
    runBrowserDomainOperation(operation, input, resolveRef);
  const bindings = bind({ graph, runNested });
  const operations = new Map<string, ImmediateOperation>();
  const model = definitions.map(definition => ({
    definition,
    domain: Object.fromEntries(
      Object.entries(bindings[definition.name] ?? {}).map(([name, operation]) => {
        const id = `${definition.name}.${name}`;
        assertBrowserOperation(operation, id);
        operations.set(id, operation);
        return [name, { name, id, entityName: definition.name, input: operation.input }];
      }),
    ),
  }));
  let pending: Promise<unknown> = Promise.resolve();
  const dispatch = createRuntimeProtocolDispatcher({
    handlers: {
      operation: request => {
        const operation = operations.get(request.operationId);
        if (request.kind !== 'invoke' || request.view || !operation)
          return {
            kind: 'invocation-result',
            result: { ok: false, message: 'Operation unavailable' },
          };
        const execute = async () => {
          const before = structuredClone(dataset);
          const priorRelationships = structuredClone(storageGraph.relationships);
          try {
            const value = await runBrowserEffect(
              withUnitOfWork(runNested(operation, (request.input ?? {}) as object)),
            );
            if (value !== undefined && !isJsonValue(value))
              throw new Error('Operation output must be JSON-safe');
            await storage?.save(entities, dataset);
            return {
              kind: 'invocation-result',
              result: { ok: true, ...(value === undefined ? {} : { value }) },
            };
          } catch (error) {
            for (const key of Object.keys(dataset)) delete dataset[key];
            Object.assign(dataset, before);
            storageGraph.relationships.splice(
              0,
              storageGraph.relationships.length,
              ...priorRelationships,
            );
            notifyInMemoryGraphRestored(dataset);
            const message = (error as { message?: unknown } | null)?.message;
            return {
              kind: 'invocation-result',
              result: {
                ok: false,
                message: typeof message === 'string' ? message : 'Operation failed',
              },
            };
          }
        };
        const result = pending.then(execute);
        pending = result.catch(() => undefined);
        return result;
      },
      'graph.read': async request => {
        const name =
          request.kind === 'graph-read-capabilities'
            ? request.entityName
            : request.selection.entityName;
        const entity = definitions.find(definition => definition.name === name);
        const capabilities = {
          orderBy: Object.keys(entity?.fields ?? {}),
          relationSelections: { version: 2, relations: [] },
        };
        if (request.kind === 'graph-read-capabilities')
          return { kind: 'graph-read-capabilities-result', entityName: name, capabilities };
        const resolved = resolveGraphReadRequest(request, { entities: definitions });
        if (!resolved.success) return resolved.error;
        await pending;
        const effect =
          request.mode === 'count'
            ? graph.count(resolved.query, undefined)
            : request.mode === 'get'
              ? graph.get(resolved.query, undefined)
              : graph.run(resolved.query, undefined);
        const value = await runBrowserEffect<unknown>(effect);
        return {
          kind: 'graph-read-result',
          value,
          ...(request.includeCapabilities ? { capabilities } : {}),
        };
      },
    },
  });
  return {
    model,
    dispatch: (request, options) => dispatch(request, undefined, options),
    observe: (read, params) => graph.observe(read, params),
    read: async (read, params) => {
      await pending;
      return runBrowserEffect(graph.get(read, params));
    },
  };
};

export const createBrowserApplication = async (
  options: Parameters<typeof createBrowserApplicationHost>[0],
) => {
  const { dispatch, ...host } = await createBrowserApplicationHost(options);
  const transport: RuntimeTransport = {
    descriptor: { kind: 'in-process' },
    request: dispatch,
  };
  return { ...host, transport };
};

export const createBrowserOperationClient = (transport: RuntimeTransport) => {
  const exchange = createRuntimeProtocolExchange({ transport });
  return async (operationId: string, input: object) => {
    const response = (await exchange({
      family: 'operation',
      body: { version: 1, kind: 'invoke', operationId, input },
    })) as { result?: { ok: boolean; message?: string; value?: unknown } };
    if (!response.result?.ok) throw new Error(response.result?.message ?? 'Operation unavailable');
    return response.result.value;
  };
};
