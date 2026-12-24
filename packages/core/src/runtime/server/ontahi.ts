import { Effect, Stream } from 'effect';

import {
  createGraphReadDispatcher as createDataGraphReadDispatcher,
  createGraphReadObserver as createDataGraphReadObserver,
  createGraphCommandDispatcher as createDataGraphCommandDispatcher,
  assertMutationReactionConfiguration,
  isReferenceFieldDefinition,
  isEntityRef,
  materializeDerivedFieldDefinitions,
  entityMutationReferenceNotFoundDiagnostic,
  query,
  safeParseGraphSchema,
  selectionAll,
  assertRegisteredDomainOperationReceivers,
  type RelationshipMutationResult,
  type AnyEntityDefinition,
  type DataGraphDefaultStorage,
  type DataGraphExecutionRuntime,
  type DataGraphObservationRuntime,
  type GraphApi,
  type GraphReadDispatcher,
  type GraphReadObserver,
  type GraphReadPolicy,
  type GraphCommandDispatcher,
  type EntityMutationCommandExecutionRuntime,
  type EntityMutationCommand,
  type EntityMutationCommandPolicy,
  type RelationshipCommandPolicy,
  type ManyToManyRelationshipCommandPolicy,
  type ManyToManyRelationshipCommandExecutionRuntime,
  type OrderedRelationshipCommandPolicy,
  type OrderedRelationshipCommandExecutionRuntime,
  type MutationReaction,
  type PortableDerivedFieldRegistry,
  type PortableOperationConditionRegistry,
  type RelationshipCommandExecutionRuntime,
} from '../../data-graph/index.js';
import { selectionReferences } from '../../model/query/selection-ast.js';
import { isRecord } from '../../value/object.js';
import { executeEntityMutationLifecycle } from '../entity-mutation/lifecycle.js';
import {
  TRANSACTIONAL_EVENT_ACCEPTANCE,
  type TransactionalEventAcceptance,
} from '../transaction.js';

import type { ArchitectureAppFacade, RegisteredArchitecture } from './app-facade.js';
import {
  createApplicationGraphReadApi,
  type ApplicationGraphReadApi,
} from './application-graph-read.js';
import { defineOntahiApplication, type OntahiApplication } from './application.js';
import { architecture } from './architecture-registry.js';
import type { ArchitectureDefinition } from './architecture-types.js';
import { getOperationRuntimeContext } from './context.js';
import { createDataGraphArchitectureAdapter } from './data-graph-app-adapter.js';
import { DATA_GRAPH_RUNTIME_RESOURCE_KEY } from './data-graph.js';
import {
  bindDomainOperationImplementation,
  createTaskDefinitionFromDurableDomainOperation,
} from './domain-operations.js';
import {
  bindOntahiEntity,
  getOntahiEntityReactions,
  getOntahiSemanticEntities,
  isOntahiEntityDeclaration,
  prepareOntahiEntity,
  resolveOntahiEntityReferences,
  type AnyOntahiEntityDeclaration,
  type BoundOntahiEntityDeclaration,
} from './entity.js';
import {
  createEventApplication,
  createInMemoryEventRuntime,
  isEventEmission,
  type AnyEventDeclaration,
  type EventApplication,
  type EventRuntime,
} from './events/index.js';
import { getCurrentInvocationContext } from './invocation-context.js';
import {
  applyContextualEntityMutationReactions,
  applyContextualRelationshipMutationReactions,
  createContextualMutationReactionExecutor,
  type ContextualMutationReactionExecutorOptions,
} from './mutation-reaction.js';
import type { TaskConfig, TaskRunSource } from './tasks.js';
import { traceRuntimeEffect } from './telemetry.js';
import { getCurrentUnitOfWork, recordAppliedGraphCommand } from './unit-of-work.js';

type AnyDataGraphRuntime = DataGraphExecutionRuntime<any, any, any, any>;
type RuntimeError<TRuntime> =
  TRuntime extends DataGraphExecutionRuntime<infer TError, any, any, any> ? TError : never;
type RuntimeReadOptions<TRuntime> =
  TRuntime extends DataGraphExecutionRuntime<any, infer TReadOptions, any, any>
    ? TReadOptions
    : never;
type RuntimeCommandOptions<TRuntime> =
  TRuntime extends DataGraphExecutionRuntime<any, any, infer TCommandOptions, any>
    ? TCommandOptions
    : never;
type StorageRuntime<TStorage> =
  TStorage extends DataGraphDefaultStorage<infer TRuntime> ? TRuntime : never;

const runDataGraphEffect = async <TValue, TError>(effect: Effect.Effect<TValue, TError>) => {
  const result = await Effect.runPromise(Effect.either(effect));
  if (result._tag === 'Left') throw result.left;
  return result.right;
};

const assertResolvedOrderedRelations = (entities: readonly AnyEntityDefinition[]) => {
  entities.forEach(source => {
    Object.entries(source.relations).forEach(([name, relation]) => {
      if (!relation.ordered) return;
      const targetField = relation.targetField
        ? relation.target.fields[relation.targetField]
        : undefined;
      if (
        relation.relationKind !== 'hasMany' ||
        !targetField ||
        !isReferenceFieldDefinition(targetField) ||
        targetField.target !== source ||
        targetField.nullable ||
        targetField.optional
      ) {
        throw new Error(
          `Ordered Relation ${source.name}.${name} requires a direct hasMany via a required Reference Field back to ${source.name}.`,
        );
      }
    });
  });
};

export type ApplicationGraphReadDispatcherFactory = <TAuthority>(
  policies: readonly GraphReadPolicy<any, TAuthority>[],
) => GraphReadDispatcher<TAuthority>;

export type ApplicationGraphReadObserverFactory = <TAuthority>(
  policies: readonly GraphReadPolicy<any, TAuthority>[],
) => GraphReadObserver<TAuthority>;

export type ApplicationGraphCommandDispatcherFactory = <TAuthority>(
  policies: readonly (
    | RelationshipCommandPolicy
    | ManyToManyRelationshipCommandPolicy
    | OrderedRelationshipCommandPolicy
    | EntityMutationCommandPolicy<any, TAuthority>
  )[],
) => GraphCommandDispatcher<TAuthority>;

export type GraphReadableOntahiApplication<TGraph extends GraphApi<any> = GraphApi<any>> =
  OntahiApplication<TGraph> & {
    createGraphReadDispatcher: ApplicationGraphReadDispatcherFactory;
  };

export type GraphObservableOntahiApplication<TGraph extends GraphApi<any> = GraphApi<any>> =
  OntahiApplication<TGraph> & {
    createGraphReadObserver: ApplicationGraphReadObserverFactory;
  };

export type GraphCommandableOntahiApplication<TGraph extends GraphApi<any> = GraphApi<any>> =
  OntahiApplication<TGraph> & {
    createGraphCommandDispatcher: ApplicationGraphCommandDispatcherFactory;
  };

type ApplicationGraph<TGraph extends GraphApi<any>, TReadOptions = undefined> = TGraph &
  ApplicationGraphReadApi<TReadOptions>;
type OntahiGraphFacade<TRuntime extends AnyDataGraphRuntime> = ReturnType<
  typeof createDataGraphArchitectureAdapter<
    unknown,
    RuntimeError<TRuntime>,
    RuntimeReadOptions<TRuntime>,
    RuntimeCommandOptions<TRuntime>,
    TRuntime,
    RelationshipMutationResult
  >
>;
type OntahiOwnedRuntimeDefinition<TRuntime extends AnyDataGraphRuntime> = {
  graph: OntahiGraphFacade<TRuntime>;
  task: TaskConfig;
};

export type OntahiCapabilities = Omit<ArchitectureDefinition<any>, 'graph' | 'task'> & {
  graph?: never;
  task?: never;
};

type OntahiCapabilityEvent<TCapabilities> =
  TCapabilities extends ArchitectureDefinition<infer TEvent> ? TEvent : unknown;

type OntahiRuntimeDefinition<
  TCapabilities extends OntahiCapabilities,
  TRuntime extends AnyDataGraphRuntime,
> = Omit<TCapabilities, 'graph' | 'task'> & OntahiOwnedRuntimeDefinition<TRuntime>;

export type OntahiApplicationBuilder<
  TCapabilities extends OntahiCapabilities = {},
  TRuntime extends AnyDataGraphRuntime = AnyDataGraphRuntime,
> = ArchitectureAppFacade<
  OntahiCapabilityEvent<TCapabilities>,
  OntahiRuntimeDefinition<TCapabilities, TRuntime>
>;

export type OntahiBinderApp<
  TCapabilities extends OntahiCapabilities = {},
  TRuntime extends AnyDataGraphRuntime = AnyDataGraphRuntime,
> = OntahiApplicationBuilder<TCapabilities, TRuntime>;

export type OntahiOptions<
  TStorage extends DataGraphDefaultStorage<AnyDataGraphRuntime>,
  TEntities extends Record<string, object> | readonly AnyOntahiEntityDeclaration[],
  TCapabilities extends OntahiCapabilities = {},
  TEvents extends readonly AnyEventDeclaration[] = readonly [],
> = {
  storage: TStorage;
  tasks?: TaskConfig;
  capabilities?: TCapabilities;
  entities:
    | TEntities
    | ((app: OntahiApplicationBuilder<TCapabilities, StorageRuntime<TStorage>>) => TEntities);
  reactions?: readonly MutationReaction[] | (() => readonly MutationReaction[]);
  events?: TEvents;
  eventRuntime?: EventRuntime;
  operationConditions?: PortableOperationConditionRegistry;
  operationBindings?: Readonly<Record<string, string>>;
  derivedFields?: PortableDerivedFieldRegistry;
  fieldGenerators?: Record<
    string,
    (context: {
      entityName: string;
      fieldName: string;
      values: Readonly<Record<string, unknown>>;
    }) => unknown
  >;
};

type BoundEntityRecord<
  TEntities,
  TRuntime extends AnyDataGraphRuntime,
> = TEntities extends readonly AnyOntahiEntityDeclaration[]
  ? {
      [TEntity in TEntities[number] as TEntity['name']]: BoundOntahiEntityDeclaration<
        TEntity,
        TRuntime,
        RelationshipMutationResult
      >;
    }
  : TEntities extends Record<string, object>
    ? TEntities
    : never;

type BoundEntityRegistrationRecord<
  TEntities extends Record<string, object>,
  TRuntime extends AnyDataGraphRuntime,
> = {
  [TName in keyof TEntities]: TEntities[TName] extends AnyOntahiEntityDeclaration
    ? BoundOntahiEntityDeclaration<TEntities[TName], TRuntime, RelationshipMutationResult>
    : TEntities[TName];
};

export type ComposedOntahiApplication<
  TStorage extends DataGraphDefaultStorage<AnyDataGraphRuntime>,
  TEntities extends Record<string, object> | readonly AnyOntahiEntityDeclaration[],
  TCapabilities extends OntahiCapabilities = {},
  TEvents extends readonly AnyEventDeclaration[] = readonly [],
> = GraphReadableOntahiApplication<
  ApplicationGraph<
    GraphApi<BoundEntityRecord<TEntities, StorageRuntime<TStorage>>>,
    RuntimeReadOptions<StorageRuntime<TStorage>>
  >
> &
  GraphObservableOntahiApplication<
    ApplicationGraph<
      GraphApi<BoundEntityRecord<TEntities, StorageRuntime<TStorage>>>,
      RuntimeReadOptions<StorageRuntime<TStorage>>
    >
  > &
  GraphCommandableOntahiApplication<
    ApplicationGraph<
      GraphApi<BoundEntityRecord<TEntities, StorageRuntime<TStorage>>>,
      RuntimeReadOptions<StorageRuntime<TStorage>>
    >
  > & {
    events: EventApplication<TEvents>;
    architecture: RegisteredArchitecture<
      OntahiCapabilityEvent<TCapabilities>,
      OntahiRuntimeDefinition<TCapabilities, StorageRuntime<TStorage>>
    >;
    storage: TStorage;
    app: OntahiApplicationBuilder<TCapabilities, StorageRuntime<TStorage>>;
    registerEntity: <TDeclaration extends AnyOntahiEntityDeclaration>(
      declaration: TDeclaration,
    ) => BoundOntahiEntityDeclaration<
      TDeclaration,
      StorageRuntime<TStorage>,
      RelationshipMutationResult
    >;
    registerBoundEntity: <TEntity extends AnyEntityDefinition, TBoundEntity extends object>(
      entity: TEntity,
      boundEntity: TBoundEntity,
    ) => TBoundEntity;
    registerBoundEntities: <TBoundEntities extends Record<string, object>>(
      boundEntities: TBoundEntities,
    ) => GraphApi<BoundEntityRegistrationRecord<TBoundEntities, StorageRuntime<TStorage>>>;
  };

export const ontahi = <
  TStorage extends DataGraphDefaultStorage<AnyDataGraphRuntime>,
  const TEntities extends Record<string, object> | readonly AnyOntahiEntityDeclaration[],
  const TCapabilities extends OntahiCapabilities = {},
  const TEvents extends readonly AnyEventDeclaration[] = readonly [],
>(
  options: OntahiOptions<TStorage, TEntities, TCapabilities, TEvents>,
): ComposedOntahiApplication<TStorage, TEntities, TCapabilities, TEvents> => {
  let applicationForReactions: OntahiApplication | undefined;
  let registeredReactions: readonly MutationReaction[] = [];
  const semanticEntities: AnyEntityDefinition[] = [];
  const configuredEventRuntime = options.eventRuntime ?? createInMemoryEventRuntime();
  const eventApplication = createEventApplication({
    declarations: options.events ?? ([] as unknown as TEvents),
    runtime: configuredEventRuntime,
  });
  const legacyEventEffector = options.capabilities?.effectors?.['emit-event'];
  const interpretEvent = async (
    value: unknown,
    causation?: import('./events/index.js').EventCausation,
  ) => {
    if (isEventEmission(value)) return eventApplication.publish(value, causation);
    if (!legacyEventEffector)
      throw new Error('No effector registered for legacy emit-event intents');
    await Effect.runPromise(legacyEventEffector({ kind: 'emit-event', event: value } as never));
  };
  const mutationReactionConfiguration: ContextualMutationReactionExecutorOptions = {
    getReactions: () => registeredReactions,
    invokeOperation: request => {
      const operation = applicationForReactions?.resolveOperation(request.operationId);
      if (!operation || !applicationForReactions) {
        throw new Error(`Unknown Operation ${request.operationId}.`);
      }
      return applicationForReactions.invokeOperation(operation, request.input);
    },
    emitEvent: event => interpretEvent(event),
  };
  const decorateDataGraphRuntime = (
    runtime: StorageRuntime<TStorage>,
    insideTransaction = false,
  ): StorageRuntime<TStorage> => {
    if (!('runEntityMutationCommand' in runtime)) return runtime as StorageRuntime<TStorage>;

    const mutationRuntime = runtime as unknown as EntityMutationCommandExecutionRuntime<unknown>;
    return new Proxy(runtime, {
      get(target, property, receiver) {
        if (property === TRANSACTIONAL_EVENT_ACCEPTANCE) {
          const scoped = Reflect.get(target, property, receiver) as
            | TransactionalEventAcceptance
            | undefined;
          if (!insideTransaction || scoped?.runtime !== configuredEventRuntime) return undefined;
          return {
            ...scoped,
            accept: emission =>
              eventApplication.publish(
                emission,
                {
                  kind: 'operation',
                  scope: getOperationRuntimeContext()?.scope ?? 'runtime.event',
                },
                scoped.accept,
              ),
          } satisfies TransactionalEventAcceptance;
        }
        if (property === 'get' || property === 'run' || property === 'count') {
          const read = Reflect.get(target, property, receiver) as (
            ...args: unknown[]
          ) => Effect.Effect<unknown, unknown>;
          return (...args: unknown[]) =>
            traceRuntimeEffect('ontahi.runtime.read', read.apply(target, args));
        }
        if (property === 'transaction') {
          if (insideTransaction) return undefined;
          const transaction = Reflect.get(target, property, receiver) as
            | ((
                work: (
                  transactionRuntime: StorageRuntime<TStorage>,
                ) => Effect.Effect<unknown, unknown>,
              ) => Effect.Effect<unknown, unknown>)
            | undefined;
          if (!transaction) return undefined;
          return (
            work: (transactionRuntime: StorageRuntime<TStorage>) => Effect.Effect<unknown, unknown>,
          ) =>
            transaction.call(target, transactionRuntime =>
              work(decorateDataGraphRuntime(transactionRuntime, true)),
            );
        }
        if (property === 'runCommand') {
          const runCommand = Reflect.get(
            target,
            property,
            receiver,
          ) as AnyDataGraphRuntime['runCommand'];
          return (
            command: Parameters<AnyDataGraphRuntime['runCommand']>[0],
            commandOptions: Parameters<AnyDataGraphRuntime['runCommand']>[1],
          ) =>
            traceRuntimeEffect(
              'ontahi.runtime.command',
              runCommand.call(target, command, commandOptions),
            ).pipe(
              Effect.tap(() =>
                Effect.sync(() =>
                  getCurrentUnitOfWork()?.mutations.changed({
                    kind: 'selection',
                    entityName: command.root.name,
                    expression:
                      command.operation === 'update' || command.operation === 'delete'
                        ? command.selection
                        : selectionAll(),
                  }),
                ),
              ),
            );
        }
        if (property === 'runGuardedUpdate') {
          const runGuardedUpdate = target.runGuardedUpdate?.bind(
            target,
          ) as AnyDataGraphRuntime['runGuardedUpdate'];
          if (!runGuardedUpdate) return undefined;
          return <TResult>(
            command: Parameters<typeof runGuardedUpdate<TResult>>[0],
            commandOptions: Parameters<typeof runGuardedUpdate<TResult>>[1],
          ) =>
            traceRuntimeEffect(
              'ontahi.runtime.command',
              runGuardedUpdate<TResult>(command, commandOptions),
            ).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  if (!command.authorization) return;
                  getCurrentUnitOfWork()?.mutations.changed({
                    kind: 'selection',
                    entityName: command.root.name,
                    expression: selectionReferences([command.authorization.target]),
                  });
                }),
              ),
            );
        }
        if (property !== 'runEntityMutationCommand') {
          const value = Reflect.get(target, property, receiver) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        }

        return (
          command: Parameters<typeof mutationRuntime.runEntityMutationCommand>[0],
          commandOptions: Parameters<typeof mutationRuntime.runEntityMutationCommand>[1],
        ) =>
          traceRuntimeEffect(
            'ontahi.runtime.command',
            Effect.gen(function* () {
              let executableCommand: EntityMutationCommand = command;
              if (command.action === 'update') {
                const entityDefinition = semanticEntities.find(
                  entity => entity.name === command.entityName,
                );
                const generatedFieldName = Object.keys(command.values).find(
                  fieldName => entityDefinition?.fields[fieldName]?.generatedBy !== undefined,
                );
                if (generatedFieldName) {
                  throw new Error(
                    `Entity Mutation Command cannot assign receiver-generated ${command.entityName}.${generatedFieldName}.`,
                  );
                }
              }
              if (command.action === 'create') {
                const entityDefinition = semanticEntities.find(
                  entity => entity.name === command.entityName,
                );
                if (!entityDefinition) {
                  throw new Error(`Unknown Entity ${command.entityName}.`);
                }
                const values = { ...command.values };
                for (const [fieldName, field] of Object.entries(entityDefinition.fields)) {
                  if (!field.generatedBy) continue;
                  if (Object.prototype.hasOwnProperty.call(values, fieldName)) {
                    throw new Error(
                      `Entity Mutation Command cannot assign receiver-generated ${command.entityName}.${fieldName}.`,
                    );
                  }
                  const generator =
                    field.generatedBy === 'uuid'
                      ? () => globalThis.crypto.randomUUID()
                      : options.fieldGenerators?.[field.generatedBy];
                  if (!generator) {
                    throw new Error(
                      `No Field generator ${JSON.stringify(field.generatedBy)} is configured for ${command.entityName}.${fieldName}.`,
                    );
                  }
                  const generated = generator({
                    entityName: command.entityName,
                    fieldName,
                    values,
                  });
                  if (!safeParseGraphSchema(field, generated).success) {
                    throw new Error(
                      `Field generator ${JSON.stringify(field.generatedBy)} returned an invalid value for ${command.entityName}.${fieldName}.`,
                    );
                  }
                  values[fieldName] = generated;
                }
                executableCommand = { ...command, values };
              }

              if (executableCommand.action !== 'delete') {
                const entityDefinition = semanticEntities.find(
                  entity => entity.name === executableCommand.entityName,
                );
                if (!entityDefinition) {
                  throw new Error(`Unknown Entity ${executableCommand.entityName}.`);
                }
                for (const [fieldName, value] of Object.entries(executableCommand.values)) {
                  const field = entityDefinition.fields[fieldName];
                  if (
                    !field ||
                    !isReferenceFieldDefinition(field) ||
                    field.mutationRequirement !== 'existing' ||
                    !isEntityRef(value)
                  ) {
                    continue;
                  }
                  const count = yield* target.count(query(field.target).where(value), undefined);
                  if (count === 1) continue;

                  const error = new Error(
                    `${command.entityName}.${fieldName} references a missing ${field.target.name}.`,
                  );
                  Object.assign(error, {
                    diagnostic: entityMutationReferenceNotFoundDiagnostic(
                      executableCommand,
                      fieldName,
                      field.target.name,
                    ),
                  });
                  throw error;
                }
              }

              const execution = yield* executeEntityMutationLifecycle(
                target as never,
                semanticEntities,
                executableCommand,
                commandOptions,
              );
              for (const outcome of execution.outcomes) {
                if (outcome.kind === 'entity') {
                  yield* applyContextualEntityMutationReactions(
                    outcome.command,
                    outcome.delta,
                    commandOptions,
                    mutationReactionConfiguration,
                  );
                } else {
                  yield* applyContextualRelationshipMutationReactions(
                    outcome.command,
                    outcome.result,
                    commandOptions,
                    mutationReactionConfiguration,
                  );
                }
              }
              return execution.delta;
            }),
          );
      },
    }) as unknown as StorageRuntime<TStorage>;
  };
  const createDataGraphRuntime = (): StorageRuntime<TStorage> =>
    decorateDataGraphRuntime(options.storage.createRuntime() as StorageRuntime<TStorage>);
  const applicationStorage = new Proxy(options.storage, {
    get(target, property, receiver) {
      if (property === 'createRuntime') return createDataGraphRuntime;
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const relationshipCommandExecutor = createContextualMutationReactionExecutor<any, any>(
    mutationReactionConfiguration,
  );
  const graph = createDataGraphArchitectureAdapter<
    unknown,
    any,
    any,
    any,
    AnyDataGraphRuntime,
    RelationshipMutationResult
  >({
    defaultStorage: applicationStorage,
    relationshipCommandExecutor,
  });
  const configuredTasks = options.tasks ?? {};
  const definition = {
    ...options.capabilities,
    effectors: {
      ...options.capabilities?.effectors,
      'emit-event': (intent: { kind: 'emit-event'; event: unknown }) =>
        Effect.promise(() => {
          const context = getOperationRuntimeContext();
          const taskRun = context?.extra?.taskRun;
          return interpretEvent(intent.event, {
            kind: 'operation',
            scope: context?.scope ?? 'runtime.intent',
            ...(isRecord(taskRun) &&
            typeof taskRun.taskId === 'string' &&
            typeof taskRun.runId === 'string'
              ? { taskRun: { taskId: taskRun.taskId, runId: taskRun.runId } }
              : {}),
          }).then(() => undefined);
        }),
    },
    graph,
    task: {
      ...configuredTasks,
      host: {
        ...configuredTasks.host,
        events: {
          runtime: configuredEventRuntime,
          declarations: options.events ?? [],
        },
        createExecutionContext: (source: TaskRunSource) => {
          const configured = configuredTasks.host?.createExecutionContext?.(source);
          if (configured) {
            if (!configured.resources.has(DATA_GRAPH_RUNTIME_RESOURCE_KEY)) {
              configured.resources.set(DATA_GRAPH_RUNTIME_RESOURCE_KEY, createDataGraphRuntime());
            }
            return {
              ...configured,
              extra: {
                ...configured.extra,
                taskRun: { taskId: source.taskId, runId: source.runId },
              },
            };
          }
          const resources = new Map(getCurrentInvocationContext()?.resources);
          resources.set(DATA_GRAPH_RUNTIME_RESOURCE_KEY, createDataGraphRuntime());
          return {
            scope: source.taskId,
            telemetrySpanName: source.taskId,
            extra: { taskRun: { taskId: source.taskId, runId: source.runId } },
            resources,
          };
        },
      },
    },
  } as unknown as OntahiRuntimeDefinition<TCapabilities, StorageRuntime<TStorage>>;
  const registered = architecture(definition);
  const declaredEntities =
    typeof options.entities === 'function' ? options.entities(registered.app) : options.entities;
  if (Array.isArray(declaredEntities)) {
    declaredEntities.forEach(prepareOntahiEntity);
  }
  const semanticDeclarations = Array.isArray(declaredEntities)
    ? declaredEntities.flatMap(getOntahiSemanticEntities)
    : Object.values(declaredEntities).filter(
        (entity): entity is AnyEntityDefinition =>
          isRecord(entity) && entity.kind === 'entity' && typeof entity.name === 'string',
      );
  const semanticEntitiesByName = new Map<string, AnyEntityDefinition>();
  semanticDeclarations.forEach(entity => {
    const existing = semanticEntitiesByName.get(entity.name);
    if (existing && existing !== entity) {
      throw new Error(`Semantic entity ${entity.name} is declared more than once.`);
    }
    semanticEntitiesByName.set(entity.name, entity);
  });
  if (Array.isArray(declaredEntities)) {
    declaredEntities.forEach(declaration =>
      resolveOntahiEntityReferences(declaration, semanticEntitiesByName),
    );
    assertResolvedOrderedRelations(semanticDeclarations);
    materializeDerivedFieldDefinitions(semanticDeclarations, options.derivedFields);
    options.storage.bindEntities?.(semanticDeclarations);
  }
  const applicationReactions =
    typeof options.reactions === 'function' ? options.reactions() : (options.reactions ?? []);
  const declaredReactions = [
    ...(Array.isArray(declaredEntities) ? declaredEntities.flatMap(getOntahiEntityReactions) : []),
    ...applicationReactions,
  ];
  assertMutationReactionConfiguration(declaredReactions);
  registeredReactions = declaredReactions.map(declaration => ({
    id: declaration.id,
    delivery: declaration.delivery,
    when: declaration.when,
    react: declaration.react,
  }));
  const entityCommands = Object.fromEntries(
    semanticDeclarations.map(entity => [entity.name, graph.defineEntity(entity)]),
  );
  const bindingContext = {
    entities: entityCommands,
    operationConditions: options.operationConditions,
    bindOperationImplementation: (
      operationId: string,
      operation: Parameters<typeof bindDomainOperationImplementation>[1],
    ) => bindDomainOperationImplementation(operationId, operation, options.operationBindings ?? {}),
  };
  const entities = (
    Array.isArray(declaredEntities)
      ? Object.fromEntries(
          declaredEntities.map(declaration => [
            declaration.name,
            bindOntahiEntity(
              declaration,
              registered.app as unknown as OntahiApplicationBuilder,
              bindingContext,
            ),
          ]),
        )
      : declaredEntities
  ) as BoundEntityRecord<TEntities, StorageRuntime<TStorage>>;
  const entityRegistry = entities as Record<string, object>;
  semanticEntities.push(...semanticDeclarations);
  const application = defineOntahiApplication({
    entities,
    runtime: registered.app,
  });
  assertRegisteredDomainOperationReceivers(
    application.graph.listDomainOperations(),
    new Set(semanticEntitiesByName.keys()),
  );
  const applicationGraph = Object.assign(
    application.graph,
    createApplicationGraphReadApi(graph, registered),
  );
  const registerDurableTasks = () =>
    application.graph.listDurableDomainOperations().forEach(operation => {
      const task = createTaskDefinitionFromDurableDomainOperation(
        operation as unknown as Parameters<
          typeof createTaskDefinitionFromDurableDomainOperation
        >[0],
      );
      (registered.app.task as { register?: (definition: typeof task) => void }).register?.(task);
    });
  registerDurableTasks();
  applicationForReactions = application;
  const assertCandidateBoundEntityReceivers = (
    candidates: ReadonlyArray<object>,
    candidateEntities: ReadonlyArray<AnyEntityDefinition>,
  ) => {
    const candidateOperations = candidates.flatMap(candidate =>
      isRecord(candidate) && isRecord(candidate.domain)
        ? Object.values(candidate.domain).filter(
            (operation): operation is { id: string } =>
              isRecord(operation) && typeof operation.id === 'string',
          )
        : [],
    );
    assertRegisteredDomainOperationReceivers(
      [...application.graph.listDomainOperations(), ...candidateOperations],
      new Set([...semanticEntitiesByName.keys(), ...candidateEntities.map(entity => entity.name)]),
    );
  };

  const registerEntity = <TDeclaration extends AnyOntahiEntityDeclaration>(
    declaration: TDeclaration,
  ): BoundOntahiEntityDeclaration<
    TDeclaration,
    StorageRuntime<TStorage>,
    RelationshipMutationResult
  > => {
    if (entityRegistry[declaration.name]) {
      throw new Error(`Entity ${declaration.name} is already registered.`);
    }
    const previousSemanticEntities = [...semanticEntities];
    const previousSemanticEntitiesByName = new Map(semanticEntitiesByName);
    const previousRegisteredReactions = registeredReactions;
    const previousEntityCommands = { ...entityCommands };
    try {
      prepareOntahiEntity(declaration);
      const nextReactions = getOntahiEntityReactions(declaration);
      assertMutationReactionConfiguration([...registeredReactions, ...nextReactions]);
      const nextSemanticEntities = getOntahiSemanticEntities(declaration);
      nextSemanticEntities.forEach(entity => {
        const existing = semanticEntitiesByName.get(entity.name);
        if (existing && existing !== entity) {
          throw new Error(`Semantic entity ${entity.name} is declared more than once.`);
        }
        semanticEntitiesByName.set(entity.name, entity);
      });
      resolveOntahiEntityReferences(declaration, semanticEntitiesByName);
      registeredReactions = [...registeredReactions, ...nextReactions];
      materializeDerivedFieldDefinitions(nextSemanticEntities);
      semanticEntities.push(...nextSemanticEntities);
      getOntahiSemanticEntities(declaration).forEach(entity => {
        entityCommands[entity.name] = graph.defineEntity(entity);
      });
      const bound = bindOntahiEntity(
        declaration,
        registered.app as unknown as OntahiApplicationBuilder,
        bindingContext,
      );
      entityRegistry[declaration.name] = bound;
      assertRegisteredDomainOperationReceivers(
        application.graph.listDomainOperations(),
        new Set(semanticEntitiesByName.keys()),
      );
      options.storage.bindEntities?.(semanticEntities);
      registerDurableTasks();
      return bound as unknown as BoundOntahiEntityDeclaration<
        TDeclaration,
        StorageRuntime<TStorage>,
        RelationshipMutationResult
      >;
    } catch (error) {
      semanticEntities.splice(0, semanticEntities.length, ...previousSemanticEntities);
      semanticEntitiesByName.clear();
      previousSemanticEntitiesByName.forEach((entity, name) =>
        semanticEntitiesByName.set(name, entity),
      );
      registeredReactions = previousRegisteredReactions;
      delete entityRegistry[declaration.name];
      Object.keys(entityCommands).forEach(name => delete entityCommands[name]);
      Object.assign(entityCommands, previousEntityCommands);
      throw error;
    }
  };
  const registerBoundEntity = <TEntity extends AnyEntityDefinition, TBoundEntity extends object>(
    entity: TEntity,
    boundEntity: TBoundEntity,
  ): TBoundEntity => {
    if (entityRegistry[entity.name]) {
      throw new Error(`Entity ${entity.name} is already registered.`);
    }
    assertCandidateBoundEntityReceivers([boundEntity], [entity]);
    semanticEntitiesByName.set(entity.name, entity);
    materializeDerivedFieldDefinitions([entity]);
    semanticEntities.push(entity);
    options.storage.bindEntities?.(semanticEntities);
    entityRegistry[entity.name] = boundEntity;
    registerDurableTasks();
    return boundEntity;
  };
  const registerBoundEntities = <TBoundEntities extends Record<string, object>>(
    boundEntities: TBoundEntities,
  ): GraphApi<BoundEntityRegistrationRecord<TBoundEntities, StorageRuntime<TStorage>>> => {
    const nextSemanticEntities: AnyEntityDefinition[] = [];

    const candidateSemanticEntities = Object.values(boundEntities).filter(
      (boundEntity): boundEntity is AnyEntityDefinition =>
        isRecord(boundEntity) &&
        boundEntity.kind === 'entity' &&
        typeof boundEntity.name === 'string',
    );
    assertCandidateBoundEntityReceivers(Object.values(boundEntities), candidateSemanticEntities);

    Object.entries(boundEntities).forEach(([registryName, boundEntity]) => {
      const existing = entityRegistry[registryName];
      if (existing) {
        if (isOntahiEntityDeclaration(boundEntity) && boundEntity.name === registryName) {
          return;
        }
        if (existing !== boundEntity) {
          throw new Error(`Entity registration ${registryName} already exists.`);
        }
        return;
      }

      entityRegistry[registryName] = boundEntity;
      if (
        'name' in boundEntity &&
        typeof boundEntity.name === 'string' &&
        'fields' in boundEntity
      ) {
        nextSemanticEntities.push(boundEntity as AnyEntityDefinition);
      }
    });

    if (nextSemanticEntities.length > 0) {
      nextSemanticEntities.forEach(entity => semanticEntitiesByName.set(entity.name, entity));
      materializeDerivedFieldDefinitions(nextSemanticEntities);
      semanticEntities.push(...nextSemanticEntities);
      options.storage.bindEntities?.(semanticEntities);
    }

    registerDurableTasks();

    return application.graph as unknown as GraphApi<
      BoundEntityRegistrationRecord<TBoundEntities, StorageRuntime<TStorage>>
    >;
  };

  const createGraphReadDispatcher: ApplicationGraphReadDispatcherFactory = policies => {
    return createDataGraphReadDispatcher({
      policies,
      scopeEntities: semanticEntities,
      relationSelections: options.storage.graphReadCapabilities?.relationSelections,
      execute: (read, mode) => {
        const runtime = createDataGraphRuntime();
        if (mode === 'get') return runDataGraphEffect(runtime.get(read, undefined));
        if (mode === 'count') return runDataGraphEffect(runtime.count(read, undefined));
        return runDataGraphEffect(runtime.run(read, undefined));
      },
    });
  };

  const createGraphReadObserver: ApplicationGraphReadObserverFactory = policies =>
    createDataGraphReadObserver({
      policies,
      observe: (read, { signal }) => {
        const runtime = createDataGraphRuntime() as AnyDataGraphRuntime &
          Partial<DataGraphObservationRuntime<any>>;
        if (!runtime.observe) {
          throw new Error('Storage runtime does not support Data Graph observation.');
        }
        const aborted = Effect.async<void>(resume => {
          if (signal.aborted) {
            resume(Effect.void);
            return;
          }
          const onAbort = () => resume(Effect.void);
          signal.addEventListener('abort', onAbort, { once: true });
          return Effect.sync(() => signal.removeEventListener('abort', onAbort));
        });
        return Stream.toAsyncIterable(
          runtime.observe(read, undefined).pipe(Stream.interruptWhen(aborted)),
        );
      },
    });

  const createGraphCommandDispatcher: ApplicationGraphCommandDispatcherFactory = policies =>
    createDataGraphCommandDispatcher({
      policies,
      execute: command => {
        const runtime = createDataGraphRuntime();
        if (!('runRelationshipCommand' in runtime)) {
          throw new Error('Storage runtime does not support Relationship Commands.');
        }
        return Effect.runPromise(
          (
            runtime as unknown as RelationshipCommandExecutionRuntime<unknown>
          ).runRelationshipCommand(command),
        ).then(result => {
          if (result.status === 'applied') recordAppliedGraphCommand(command);
          return result;
        });
      },
      executeManyToMany: command => {
        const runtime = createDataGraphRuntime();
        if (!('runManyToManyRelationshipCommand' in runtime)) {
          throw new Error('Storage runtime does not support many-to-many Relationship Commands.');
        }
        return Effect.runPromise(
          (
            runtime as unknown as ManyToManyRelationshipCommandExecutionRuntime<unknown>
          ).runManyToManyRelationshipCommand(command),
        ).then(result => {
          if (result.status === 'applied') recordAppliedGraphCommand(command);
          return result;
        });
      },
      executeOrdered: command => {
        const runtime = createDataGraphRuntime();
        if (!('runOrderedRelationshipCommand' in runtime)) {
          throw new Error('Storage runtime does not support ordered Relationship Commands.');
        }
        return Effect.runPromise(
          (
            runtime as unknown as OrderedRelationshipCommandExecutionRuntime<unknown>
          ).runOrderedRelationshipCommand(command),
        ).then(result => {
          if (result.status === 'applied') recordAppliedGraphCommand(command);
          return result;
        });
      },
      executeEntityMutation: command => {
        const runtime = createDataGraphRuntime();
        if (!('runEntityMutationCommand' in runtime)) {
          throw new Error('Storage runtime does not support Entity Mutation Commands.');
        }
        return Effect.runPromise(
          (
            runtime as unknown as EntityMutationCommandExecutionRuntime<unknown>
          ).runEntityMutationCommand(command),
        );
      },
    });

  return Object.assign(application, {
    events: eventApplication.api,
    graph: applicationGraph,
    app: registered.app,
    architecture: registered,
    registerBoundEntities,
    registerBoundEntity,
    registerEntity,
    createGraphReadDispatcher,
    createGraphReadObserver,
    createGraphCommandDispatcher,
    storage: options.storage,
  });
};
