import {
  createInMemoryDataGraphStorage,
  query,
  type AnyEntityDefinition,
  type DataGraphExecutionRuntime,
  type DataGraphObservationRuntime,
  type DataGraphTransactionCapability,
  type EntityMutationCommandExecutionRuntime,
  type ManyToManyRelationshipCommandExecutionRuntime,
  type OrderedRelationshipCommandExecutionRuntime,
  type RelationshipCommandExecutionRuntime,
  type QueryOrView,
} from '@ontahi/core';
import { runBrowserEffect } from '@ontahi/core/runtime/browser';
import {
  captureRuntimeTraceContext,
  deferredTaskRuntimeName,
  executeEntityMutationLifecycle,
  isTaskExecutionState,
  notifyInMemoryGraphRestored,
  resolveGraphReadRequest,
  type EntityRefInputResolver,
  type ImmediateOperation,
  type TaskDefinition,
  type TaskStorage,
} from '@ontahi/core/runtime/operation-host';
import {
  createRuntimeProtocolDispatcher,
  createRuntimeProtocolExchange,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import { cloneJson, isJsonValue } from '@ontahi/core/value/json';
import { hasOwn } from '@ontahi/core/value/object';
import { Effect, FiberRef, Stream } from 'effect';

import {
  assertBrowserOperation,
  runBrowserDomainOperation,
} from '../execution/domain-operation.js';
import { withUnitOfWork } from '../execution/unit-of-work.js';
import type { BrowserEntityRegistration, BrowserSnapshotStorage } from '../storage/contracts.js';

type Graph = DataGraphExecutionRuntime<unknown> &
  EntityMutationCommandExecutionRuntime<unknown> &
  RelationshipCommandExecutionRuntime<unknown> &
  ManyToManyRelationshipCommandExecutionRuntime<unknown> &
  OrderedRelationshipCommandExecutionRuntime<unknown>;
type BrowserGraphRuntime = Graph &
  DataGraphObservationRuntime<unknown> &
  DataGraphTransactionCapability<Graph, unknown>;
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
  readonly observe: DataGraphObservationRuntime<unknown>['observe'];
};

export const createBrowserApplicationHost = async ({
  entities,
  storage,
  graphRuntime,
  durableTasks,
  bind,
}: {
  readonly entities: readonly BrowserEntityRegistration[];
  readonly storage?: BrowserSnapshotStorage;
  readonly graphRuntime?: BrowserGraphRuntime;
  readonly durableTasks?: {
    registerTask(task: TaskDefinition<any, any>): void;
    taskStorage: Pick<TaskStorage, 'create'>;
  };
  readonly bind: (context: { graph: Graph; runNested: RunNested }) => OperationBindings;
}): Promise<BrowserApplication> => {
  const definitions = entities.map(({ definition }) => definition);
  if (new Set(definitions.map(entity => entity.name)).size !== definitions.length)
    throw new Error('Browser application entity names must be unique');
  if (storage && graphRuntime)
    throw new Error('Choose browser snapshot persistence or a transactional graph runtime.');
  const loaded = await storage?.load(entities);
  const dataset = loaded?.dataset ?? Object.create(null);
  const memory = createInMemoryDataGraphStorage({
    dataset,
    entities: definitions,
    relationships: [...(loaded?.relationships ?? [])],
  });
  const graph = graphRuntime ?? memory.createRuntime();
  const scopedGraph = FiberRef.unsafeMake<Graph>(graph);
  const withinGraph = <A, E>(work: (runtime: Graph) => Effect.Effect<A, E>) =>
    Effect.flatMap(FiberRef.get(scopedGraph), work);
  const operationGraph: Graph = {
    get: (read, params) => withinGraph(runtime => runtime.get(read, params)),
    run: (read, params) => withinGraph(runtime => runtime.run(read, params)),
    count: (read, params) => withinGraph(runtime => runtime.count(read, params)),
    stream: (read, params) =>
      Stream.unwrap(Effect.map(FiberRef.get(scopedGraph), runtime => runtime.stream(read, params))),
    runCommand: command => withinGraph(runtime => runtime.runCommand(command)),
    runEntityMutationCommand: command =>
      withinGraph(runtime =>
        executeEntityMutationLifecycle(runtime, definitions, command, undefined).pipe(
          Effect.map(result => result.delta),
        ),
      ),
    runRelationshipCommand: command =>
      withinGraph(runtime => runtime.runRelationshipCommand(command)),
    runManyToManyRelationshipCommand: command =>
      withinGraph(runtime => runtime.runManyToManyRelationshipCommand(command)),
    runOrderedRelationshipCommand: command =>
      withinGraph(runtime => runtime.runOrderedRelationshipCommand(command)),
  };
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
      return operationGraph.get(read, undefined);
    };
    resolvers.set(entity, resolver);
    return resolver;
  };
  const runNested: RunNested = (operation, input) =>
    runBrowserDomainOperation(operation, input, resolveRef);
  const bindings = bind({ graph: operationGraph, runNested });
  const operations = new Map<string, ImmediateOperation>();
  const model = definitions.map(definition => ({
    definition,
    domain: Object.fromEntries(
      Object.entries(bindings[definition.name] ?? {}).map(([name, operation]) => {
        const id = `${definition.name}.${name}`;
        assertBrowserOperation(operation, id, Boolean(durableTasks));
        if (operation.durable) {
          const durable = operation.durable;
          if (
            durable.runtime !== 'in-process' ||
            !durable.execution ||
            durable.steps?.length ||
            durable.idempotency ||
            durable.externalEffects?.length ||
            durable.source
          ) {
            throw new Error(
              `Browser durable Operation ${id} requires an explicit in-process checkpoint definition.`,
            );
          }
          durableTasks!.registerTask({
            id: durable.taskId ?? id,
            input: operation.input,
            output: durable.finalOutput,
            progress: durable.progress,
            execution: durable.execution,
            run: () => Effect.dieMessage('Expected explicit checkpoint execution'),
          });
        }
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
        if (operation.durable && durableTasks) {
          const durable = operation.durable;
          const parsed = operation.input.safeParse(request.input ?? {});
          if (!parsed.success || !isJsonValue(parsed.data)) {
            return {
              kind: 'invocation-result',
              result: { ok: false, message: 'Invalid operation input' },
            };
          }
          const admit = async () => {
            try {
              const input = parsed.data;
              const state = durable.execution?.initial(input);
              if (!isTaskExecutionState(state)) {
                throw new Error('Worker execution requires a valid explicit Task.');
              }
              const ref = {
                taskId: durable.taskId ?? request.operationId,
                runId: crypto.randomUUID(),
              };
              const source = await runBrowserEffect(
                durableTasks.taskStorage.create({
                  ...ref,
                  input,
                  subject: durable.subject?.(input),
                  trigger:
                    typeof durable.trigger === 'function'
                      ? durable.trigger(input)
                      : durable.trigger,
                  runtime: { name: deferredTaskRuntimeName },
                  enqueueTrace: captureRuntimeTraceContext(),
                  checkpoint: { version: 1, state: cloneJson(state) },
                }),
              );
              return {
                kind: 'invocation-result' as const,
                result: { ok: true as const, value: { ...ref, status: source.status } },
              };
            } catch (error) {
              const message = (error as { message?: unknown } | null)?.message;
              return {
                kind: 'invocation-result' as const,
                result: {
                  ok: false as const,
                  message:
                    typeof message === 'string' ? message : 'Could not start durable Operation',
                },
              };
            }
          };
          const result = pending.then(admit);
          pending = result.catch(() => undefined);
          return result;
        }
        const execute = async () => {
          const before = graphRuntime ? undefined : structuredClone(dataset);
          const priorRelationships = graphRuntime
            ? undefined
            : structuredClone(memory.relationships);
          const invoke = withUnitOfWork(runNested(operation, (request.input ?? {}) as object)).pipe(
            Effect.tap(value =>
              value !== undefined && !isJsonValue(value)
                ? Effect.fail(new Error('Operation output must be JSON-safe'))
                : Effect.void,
            ),
          );
          try {
            const value = await runBrowserEffect(
              graphRuntime
                ? graphRuntime.transaction(scoped => Effect.locally(invoke, scopedGraph, scoped))
                : invoke,
            );
            await storage?.save(entities, { dataset, relationships: memory.relationships });
            return {
              kind: 'invocation-result',
              result: { ok: true, ...(value === undefined ? {} : { value }) },
            };
          } catch (error) {
            if (before && priorRelationships) {
              for (const key of Object.keys(dataset)) delete dataset[key];
              Object.assign(dataset, before);
              memory.relationships.splice(0, memory.relationships.length, ...priorRelationships);
              notifyInMemoryGraphRestored(dataset);
            }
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
