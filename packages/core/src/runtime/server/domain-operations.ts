import { createHash } from 'node:crypto';

import { Effect, Utils } from 'effect';

import {
  type OperationConditionContracts,
  type PortableOperationConditions,
} from '../../computation/expression/condition.js';
import { normalizeGraphSchemaClientInput } from '../../data-graph/client-input.js';
import { GraphCommand } from '../../data-graph/command.js';
import {
  graphSchema,
  type AnyEntityDefinition,
  type GraphSchemaDefinition,
  type GraphSchemaFields,
  type GraphSchemaLike,
  type GraphSelectionDefinition,
  type InferGraphSchemaValue,
  type InferEntityRecord,
} from '../../data-graph/definitions.js';
import type { DomainOperationExecutionMetadata } from '../../data-graph/operation-execution.js';
import {
  attachOperationInputSchema,
  type OperationInputSchema,
} from '../../data-graph/operation-input.js';
import type { GraphReadSpec } from '../../data-graph/query.js';
import type { SemanticSelection } from '../../data-graph/selection-ast.js';
import { Selection } from '../../data-graph/selection-value.js';
import { GraphSelection } from '../../data-graph/selection.js';
import type {
  InferEntityViewResult,
  RecursiveEntityViewDefinition,
} from '../../data-graph/view.js';
import {
  type EntityRefInputResolver,
  type SemanticSelectionPublicInput,
} from '../../model/entity/ref/input.js';
import type { EntityRef, EntityRefLocator, SchemaEntityRef } from '../../model/entity/ref/model.js';
import type { GraphOutputDescriptor } from '../../model/operation/output.js';
import { isJsonValue, stringifyCanonicalJson } from '../../value/json.js';
import { hasOwn } from '../../value/object.js';
import {
  createRuntimeBoundDataGraphApi,
  type RuntimeBoundSelection,
} from '../data/runtime-bound-api.js';
import type { DataGraphExecutionRuntime } from '../data/runtime.js';
import { anonymousExecutionIdentity, executionIdentityCacheKey } from '../identity.js';
import {
  resolveDomainOperations,
  type DurableOperationDeclarationMetadata as PortableDurableOperationDeclarationMetadata,
  type DomainOperationBridgeMetadata,
  type DomainOperationDefaults,
  type DomainOperationGraphOpsMetadata,
  type DomainOperationMetadata,
  type DomainOperationReceiverDeclaration,
  type DomainOperationReceiverDescriptor,
  type ResolveDomainOperations,
} from '../query/graph-api.js';
import { RelationRootSelection } from '../query/relation-root.js';

import {
  getOperationRuntimeContext,
  operationRuntimeContextStorage,
  selectOperationImplementation,
  toContextRecord,
} from './context.js';
import { getRequiredDataGraphRuntime } from './data-graph.js';
import { layer } from './dsl.js';
import type { EffectSuccessPayload } from './effect-intents/types.js';
import { executeEffectIntents, normalizeEffectSuccess } from './intents.js';
import { getCurrentInvocationContext } from './invocation-context.js';
import type { LayerConcern } from './layer-types.js';
import type { OperationCacheConfig, OperationEffectsConfig } from './operation/options-types.js';
import { materializeDomainOperationConditions } from './operation/portable-conditions.js';
import type { OperationInput, OperationRequirement } from './operation/requirement-types.js';
import { runServerOperation } from './operation/run.js';
import type {
  OperationRuntimeError,
  OperationResult,
  SuccessResult,
  OperationFailure,
} from './operation/types.js';
import type { ServerRuntimeValueRef } from './operation/value-ref.js';
import {
  assertSupportedExistingOperationRefs,
  hasExistingOperationRefs,
  hydrateSchemaNativeOperationRefs,
  materializeExistingOperationRefs,
} from './operation-ref.js';
import { toOperationInvocationResult, type OperationInvocationResult } from './operation-result.js';
import { unitOfWorkEntityRefInputResolutionScope } from './ref-resolution.js';
import { bindRequirements } from './requirements.js';
import { toTaskFailure } from './tasks/failures.js';
import type {
  TaskContext,
  TaskDefinition,
  TaskExecutionDefinition,
  TaskExecutionState,
  TaskFailure,
  TaskRunRef,
  TaskStartOptions,
  TaskStepDefinition,
  TaskSubject,
  TaskTrigger,
} from './tasks/types.js';
import { markRuntimeSuccess, withRuntimeSpan } from './telemetry.js';

export type OperationSchema<TValue = unknown> = GraphSchemaLike<TValue>;

type InputSchemaLike<TInput> = OperationSchema<TInput>;
type OutputSchemaLike<TResult = unknown> = OperationSchema<TResult>;
const EmptyInputSchema = graphSchema.object({});

const operationInputDataGraph = createRuntimeBoundDataGraphApi<
  OperationRuntimeError,
  undefined,
  undefined,
  OperationRuntimeError
>(() =>
  getRequiredDataGraphRuntime<
    DataGraphExecutionRuntime<OperationRuntimeError, undefined, undefined, OperationRuntimeError>
  >(),
);

type DefaultOperationRefResolution<TEntity extends AnyEntityDefinition> = Effect.Effect<
  InferEntityRecord<TEntity['fields']> | null,
  OperationRuntimeError
>;

const defaultOperationRefResolvers = new WeakMap<
  AnyEntityDefinition,
  EntityRefInputResolver<string, unknown>
>();

const getDefaultOperationRefResolver = <TEntity extends AnyEntityDefinition>(
  entityDefinition: TEntity,
): EntityRefInputResolver<TEntity['name'], DefaultOperationRefResolution<TEntity>> => {
  const existing = defaultOperationRefResolvers.get(entityDefinition);
  if (existing) {
    return existing as EntityRefInputResolver<
      TEntity['name'],
      DefaultOperationRefResolution<TEntity>
    >;
  }

  const resolver = ((ref: { locator: Record<string, unknown> }) => {
    const locatorEntries = Object.entries(ref.locator);
    const unsupportedFields = locatorEntries
      .map(([fieldName]) => fieldName)
      .filter(fieldName => !(fieldName in entityDefinition.fields));

    if (locatorEntries.length === 0) {
      return Effect.die(
        new Error(
          `Default ref resolver for ${entityDefinition.name} cannot resolve an empty locator. Pass a locator declared on ${entityDefinition.name} or use resolveWith(...) for custom references.`,
        ),
      ) as DefaultOperationRefResolution<TEntity>;
    }

    if (unsupportedFields.length > 0) {
      return Effect.die(
        new Error(
          `Default ref resolver for ${entityDefinition.name} cannot resolve locator field${
            unsupportedFields.length === 1 ? '' : 's'
          } ${unsupportedFields.join(', ')} because ${
            unsupportedFields.length === 1 ? 'it is not a field' : 'they are not fields'
          } on ${entityDefinition.name}. Use resolveWith(...) for virtual/path locators.`,
        ),
      ) as DefaultOperationRefResolution<TEntity>;
    }

    const entity = operationInputDataGraph.bindSelectionEntity(entityDefinition);
    const selection = locatorEntries.reduce(
      (currentSelection, [fieldName, value]) =>
        currentSelection.where(root => {
          const fieldRef = (
            root as unknown as Record<string, { eq: (nextValue: unknown) => never }>
          )[fieldName];
          return fieldRef.eq(value);
        }),
      entity.all(),
    );

    return selection.get() as DefaultOperationRefResolution<TEntity>;
  }) as EntityRefInputResolver<TEntity['name'], DefaultOperationRefResolution<TEntity>>;

  defaultOperationRefResolvers.set(entityDefinition, resolver);
  return resolver;
};

const hydrateOperationInputRefs = <TInput extends object>(
  operation: Pick<ResolvedDomainOperationDeclaration<any, any, any, any>, 'input'>,
  input: TInput,
  resolutionScope = unitOfWorkEntityRefInputResolutionScope,
): TInput =>
  hydrateSchemaNativeOperationRefs(
    operation.input,
    input,
    getDefaultOperationRefResolver,
    resolutionScope,
  );

export type DomainOperationSuccess = unknown;

export type HydratedSemanticSelection<
  TEntity extends AnyEntityDefinition,
  TCardinality extends 'one' | 'many' | undefined = 'one' | 'many' | undefined,
> = RuntimeBoundSelection<
  TEntity,
  TCardinality,
  OperationRuntimeError,
  undefined,
  undefined,
  OperationRuntimeError
>;

type SchemaNativeRefResolution<TEntity, TCustomResolution> = [TCustomResolution] extends [never]
  ? TEntity extends AnyEntityDefinition
    ? Effect.Effect<InferEntityRecord<TEntity['fields']> | null, OperationRuntimeError>
    : never
  : TCustomResolution;

export type HydratedEntityRef<
  TEntityName extends string,
  TLocator extends EntityRefLocator,
  TEntity,
  TCustomResolution,
> = EntityRef<TEntityName, TLocator> & {
  /** Read the referenced entity through a view in the active operation runtime. */
  read: <
    TView extends RecursiveEntityViewDefinition<
      AnyEntityDefinition & { name: TEntityName },
      any,
      any
    >,
  >(
    view: TView,
  ) => Effect.Effect<InferEntityViewResult<TView> | null, OperationRuntimeError>;
  resolve: () => SchemaNativeRefResolution<TEntity, TCustomResolution>;
  invalidate: () => void;
  refresh: () => SchemaNativeRefResolution<TEntity, TCustomResolution>;
};

type UnwrapSchemaNativeRefResolution<TResolution> =
  TResolution extends Effect.Effect<infer TValue, any, any>
    ? TValue
    : TResolution extends PromiseLike<infer TValue>
      ? TValue
      : TResolution;

type ExistingEntityParticipant<
  TEntityName extends string,
  TLocator extends EntityRefLocator,
  TEntity,
  TCustomResolution,
> = NonNullable<
  UnwrapSchemaNativeRefResolution<SchemaNativeRefResolution<TEntity, TCustomResolution>>
> & {
  readonly ref: EntityRef<TEntityName, TLocator>;
};

type HydratedTopLevelOperationInputValue<TInput> =
  TInput extends SchemaEntityRef<
    infer TEntityName,
    infer TLocator,
    infer TEntity,
    infer TCustomResolution,
    infer TRequirement
  >
    ? TRequirement extends 'existing'
      ? ExistingEntityParticipant<TEntityName, TLocator, TEntity, TCustomResolution>
      : HydratedEntityRef<TEntityName, TLocator, TEntity, TCustomResolution>
    : HydratedSemanticSelections<TInput>;

type HydratedSemanticSelections<TInput> =
  TInput extends EntityRef<any, any>
    ? TInput
    : TInput extends SemanticSelection<any, infer TEntity, infer TCardinality>
      ? TEntity extends AnyEntityDefinition
        ? HydratedSemanticSelection<TEntity, TCardinality>
        : TInput
      : TInput extends Date
        ? TInput
        : TInput extends (infer TItem)[]
          ? HydratedSemanticSelections<TItem>[]
          : TInput extends readonly (infer TItem)[]
            ? readonly HydratedSemanticSelections<TItem>[]
            : TInput extends object
              ? { [TKey in keyof TInput]: HydratedSemanticSelections<TInput[TKey]> }
              : TInput;

export type HydratedOperationInput<TInput> =
  TInput extends SemanticSelection<any, any, any>
    ? HydratedSemanticSelections<TInput>
    : TInput extends Date | readonly unknown[]
      ? HydratedSemanticSelections<TInput>
      : TInput extends object
        ? { [TKey in keyof TInput]: HydratedTopLevelOperationInputValue<TInput[TKey]> }
        : TInput;

type DomainOperationGraphRead<TResult> = TResult extends readonly (infer TItem)[]
  ? { build: () => GraphReadSpec<any, TItem> }
  : never;

type AnyDomainOperationGraphRead = { build: () => GraphReadSpec<any, any> };

const isDomainOperationGraphRead = (value: unknown): value is AnyDomainOperationGraphRead =>
  value instanceof GraphSelection || value instanceof RelationRootSelection;

type ExecutableDomainOperationRunResult<
  TResult extends DomainOperationSuccess,
  TFailure extends OperationFailure,
  TInfraError extends OperationRuntimeError,
> =
  | Effect.Effect<TResult | EffectSuccessPayload<TResult>, TFailure | TInfraError>
  | GraphCommand<any, any, TResult>
  | DomainOperationGraphRead<TResult>
  | Selection<any, any>;

export type DomainOperationRun<
  TInput extends OperationInput,
  TResult extends DomainOperationSuccess = DomainOperationSuccess,
  TFailure extends OperationFailure = OperationFailure,
  TInfraError extends OperationRuntimeError = never,
> = (
  input: TInput,
  context?: TaskContext,
) =>
  | ExecutableDomainOperationRunResult<TResult, TFailure, TInfraError>
  | Effect.fn.Return<TResult | EffectSuccessPayload<TResult>, NoInfer<TFailure> | TInfraError>;

const invokeDomainOperationRun = <
  TInput extends OperationInput,
  TResult extends DomainOperationSuccess,
  TFailure extends OperationFailure,
  TInfraError extends OperationRuntimeError,
>(
  run: DomainOperationRun<TInput, TResult, TFailure, TInfraError>,
  input: TInput,
  context?: TaskContext,
): ExecutableDomainOperationRunResult<TResult, TFailure, TInfraError> =>
  (Utils.isGeneratorFunction(run)
    ? Effect.fnUntraced(run)(input, context)
    : run(input, context)) as ExecutableDomainOperationRunResult<TResult, TFailure, TInfraError>;

export type DomainOperationCacheMetadata<TInput extends OperationInput> =
  OperationCacheConfig<TInput>;

export type DomainOperationEffectsMetadata<
  TInput extends OperationInput,
  TResult extends DomainOperationSuccess,
> = Omit<OperationEffectsConfig<TInput, TResult>, 'affects'> & {
  affects?: (args: {
    input: TInput;
    result: SuccessResult<TResult>;
  }) => ReadonlyArray<ServerRuntimeValueRef>;
};

export type DurableOperationDeclarationMetadata<
  TInput = unknown,
  TResult = unknown,
> = PortableDurableOperationDeclarationMetadata<TInput, TResult> & {
  /** Experimental explicit execution machine. Its state remains private to the Task Runtime. */
  execution?: TaskExecutionDefinition<TInput, TaskExecutionState, TResult>;
};

type ServerDomainOperationMetadata<
  TInput extends OperationInput = OperationInput,
  TResult extends DomainOperationSuccess = DomainOperationSuccess,
> = Omit<
  DomainOperationMetadata<TInput, DomainOperationCacheMetadata<TInput>, TResult>,
  'authority' | 'exposure' | 'durable' | 'conditions' | 'implementation' | 'receiver'
> &
  Partial<
    Pick<
      DomainOperationMetadata<TInput, DomainOperationCacheMetadata<TInput>, TResult>,
      'authority' | 'exposure'
    >
  > & {
    durable?: DurableOperationDeclarationMetadata<TInput, TResult>;
    receiver?: DomainOperationReceiverDeclaration;
  };

export type DomainOperationDeclaration<
  TInput extends OperationInput = OperationInput,
  TResult extends DomainOperationSuccess = DomainOperationSuccess,
  TFailure extends OperationFailure = OperationFailure,
  TInfraError extends OperationRuntimeError = never,
> = Omit<ServerDomainOperationMetadata<TInput, TResult>, 'execution'> & {
  input?: InputSchemaLike<TInput>;
  output?: OutputSchemaLike<TResult>;
  graphOutput?: GraphOutputDescriptor;
  graphOps?: DomainOperationGraphOpsMetadata;
  execution?: DomainOperationExecutionMetadata<TFailure['reason']>;
  layer?: string;
  run: DomainOperationRun<HydratedOperationInput<NoInfer<TInput>>, TResult, TFailure, TInfraError>;
  implementations?: DomainOperationImplementations<TInput, TResult, TFailure, TInfraError>;
  dispatch?: DomainOperationImplementationDispatch | DomainOperationEnvironmentBinding;
  defectLogMessage?: string;
  defectPublicMessage?: string;
  extra?: (input: TInput) => Record<string, unknown>;
  telemetrySpanName?: string;
  requires?: ReadonlyArray<OperationRequirement<TInput>>;
  concerns?: ReadonlyArray<LayerConcern<TInput, unknown>>;
  contracts?: OperationConditionContracts<TInput>;
  effects?: DomainOperationEffectsMetadata<TInput, TResult>;
  onSuccess?: (args: {
    input: TInput;
    result: OperationResult<TResult, TFailure>;
  }) => Promise<unknown> | unknown;
  onStarted?: (args: {
    input: TInput;
    result: OperationResult<TaskRunRef, TFailure | TaskFailure>;
  }) => Promise<unknown> | unknown;
};

export type DomainOperationImplementation<
  TInput extends OperationInput = OperationInput,
  TResult extends DomainOperationSuccess = DomainOperationSuccess,
  TFailure extends OperationFailure = OperationFailure,
  TInfraError extends OperationRuntimeError = never,
> = {
  readonly kind?: string;
  readonly run: DomainOperationRun<
    HydratedOperationInput<NoInfer<TInput>>,
    TResult,
    TFailure,
    TInfraError
  >;
};

export type DomainOperationImplementations<
  TInput extends OperationInput = OperationInput,
  TResult extends DomainOperationSuccess = DomainOperationSuccess,
  TFailure extends OperationFailure = OperationFailure,
  TInfraError extends OperationRuntimeError = never,
> = Record<string, DomainOperationImplementation<TInput, TResult, TFailure, TInfraError>>;

export type DomainOperationImplementationDispatch<TName extends string = string> = {
  readonly use: TName;
};

export type DomainOperationEnvironmentBinding = {
  readonly kind: 'environment-binding';
  readonly binding: string;
};

export const operationBinding = (binding: string): DomainOperationEnvironmentBinding => ({
  kind: 'environment-binding',
  binding,
});

export type DomainOperationDeclarations = Record<
  string,
  DomainOperationDeclaration<any, any, any, any>
>;

export type InferOperationSchemaValue<TSchema extends GraphSchemaDefinition> =
  InferGraphSchemaValue<TSchema>;

export type ResolvedDomainOperationDeclaration<
  TInput extends OperationInput = OperationInput,
  TResult extends DomainOperationSuccess = DomainOperationSuccess,
  TFailure extends OperationFailure = OperationFailure,
  TInfraError extends OperationRuntimeError = never,
> = Omit<
  DomainOperationDeclaration<TInput, TResult, TFailure, TInfraError>,
  'run' | 'contracts' | 'receiver'
> & {
  id: string;
  entityName: string;
  name: string;
  authority: 'server';
  exposure: Exclude<DomainOperationMetadata<TInput>['exposure'], undefined>;
  input: InputSchemaLike<TInput>;
  layer: string;
  run: DomainOperationRun<any, TResult, TFailure, TInfraError>;
  conditions?: PortableOperationConditions;
  receiver?: DomainOperationReceiverDescriptor;
};

type DefinedDomainOperation<
  TInput extends OperationInput,
  TResult extends DomainOperationSuccess,
  TFailure extends OperationFailure,
  TInfraError extends OperationRuntimeError,
  TOutput extends OutputSchemaLike<any> | undefined,
> = Omit<DomainOperationDeclaration<TInput, TResult, TFailure, TInfraError>, 'output'> & {
  authority: 'server';
  input: OperationInputSchema<InputSchemaLike<TInput>, TInput>;
} & (TOutput extends OutputSchemaLike<any> ? { output: TOutput } : { output?: undefined });

type AuthoredOperationInput<TInput extends OperationInput> =
  | InputSchemaLike<TInput>
  | (GraphSchemaFields & { [TKey in keyof TInput]: GraphSchemaLike<TInput[TKey]> });

type DefineDomainOperationCall = {
  <
    TInput extends OperationInput,
    TResult extends DomainOperationSuccess,
    TFailure extends OperationFailure = OperationFailure,
    TInfraError extends OperationRuntimeError = never,
    TOutput extends OutputSchemaLike<any> | undefined = undefined,
  >(
    operation: Omit<
      DomainOperationDeclaration<TInput, TResult, TFailure, TInfraError>,
      'input' | 'kind' | 'durable' | 'execution' | 'output' | 'implementations' | 'dispatch'
    > & {
      durable: DurableOperationDeclarationMetadata<TInput, TResult>;
      input?: AuthoredOperationInput<TInput>;
      output?: TOutput;
      implementations?: never;
      dispatch?: never;
    },
  ): DefinedDomainOperation<TInput, TResult, TFailure, TInfraError, TOutput> & {
    durable: DurableOperationDeclarationMetadata<TInput, TResult>;
  };
  <
    TInput extends OperationInput,
    TResult extends DomainOperationSuccess,
    TFailure extends OperationFailure = OperationFailure,
    TInfraError extends OperationRuntimeError = never,
    TOutput extends OutputSchemaLike<any> | undefined = undefined,
  >(
    operation: Omit<
      DomainOperationDeclaration<TInput, TResult, TFailure, TInfraError>,
      'input' | 'kind' | 'execution' | 'output' | 'implementations' | 'dispatch'
    > & {
      execution?: Omit<DomainOperationExecutionMetadata<TFailure['reason']>, 'atomicity'> & {
        atomicity?: never;
      };
      input?: AuthoredOperationInput<TInput>;
      output?: TOutput;
      implementations?: never;
      dispatch?: never;
    },
  ): DefinedDomainOperation<TInput, TResult, TFailure, TInfraError, TOutput>;
  <
    TInput extends OperationInput,
    TResult extends DomainOperationSuccess,
    TFailure extends OperationFailure = OperationFailure,
    TInfraError extends OperationRuntimeError = never,
    TOutput extends OutputSchemaLike<any> | undefined = undefined,
    TImplementations extends DomainOperationImplementations<
      TInput,
      TResult,
      TFailure,
      TInfraError
    > = DomainOperationImplementations<TInput, TResult, TFailure, TInfraError>,
  >(
    operation: Omit<
      DomainOperationDeclaration<TInput, TResult, TFailure, TInfraError>,
      'input' | 'kind' | 'durable' | 'execution' | 'output' | 'run' | 'implementations' | 'dispatch'
    > & {
      execution?: Omit<DomainOperationExecutionMetadata<TFailure['reason']>, 'atomicity'> & {
        atomicity?: never;
      };
      input?: AuthoredOperationInput<TInput>;
      output?: TOutput;
      run?: never;
      durable?: never;
      implementations: TImplementations;
      dispatch:
        | DomainOperationImplementationDispatch<keyof TImplementations & string>
        | DomainOperationEnvironmentBinding;
    },
  ): DefinedDomainOperation<TInput, TResult, TFailure, TInfraError, TOutput> & {
    implementations: TImplementations;
    dispatch:
      | DomainOperationImplementationDispatch<keyof TImplementations & string>
      | DomainOperationEnvironmentBinding;
  };
};

type DefineAtomicDomainOperation = <
  TInput extends OperationInput,
  TResult extends DomainOperationSuccess,
  TFailure extends OperationFailure = OperationFailure,
  TInfraError extends OperationRuntimeError = never,
  TOutput extends OutputSchemaLike<any> | undefined = undefined,
>(
  operation: Omit<
    DomainOperationDeclaration<TInput, TResult, TFailure, TInfraError>,
    'input' | 'kind' | 'durable' | 'execution' | 'output' | 'implementations' | 'dispatch'
  > & {
    execution?: Omit<DomainOperationExecutionMetadata<TFailure['reason']>, 'atomicity'> & {
      atomicity?: never;
    };
    input?: AuthoredOperationInput<TInput>;
    output?: TOutput;
    implementations?: never;
    dispatch?: never;
  },
) => DefinedDomainOperation<TInput, TResult, TFailure, TInfraError, TOutput> & {
  execution: DomainOperationExecutionMetadata<TFailure['reason']> & { atomicity: 'required' };
};

export type DefineDomainOperation = DefineDomainOperationCall & {
  atomic: DefineAtomicDomainOperation;
};

const defineDomainOperationImplementation = (
  operation: Omit<DomainOperationDeclaration<any, any, any, any>, 'kind' | 'run' | 'input'> & {
    input?: InputSchemaLike<any> | GraphSchemaFields;
    run?: DomainOperationRun<any, any, any, any>;
  },
) => {
  const authoredInput = operation.input ?? EmptyInputSchema;
  const input =
    typeof authoredInput.kind === 'string'
      ? (authoredInput as InputSchemaLike<any>)
      : graphSchema.object(authoredInput as GraphSchemaFields);
  assertSupportedExistingOperationRefs(input);
  if (operation.durable && hasExistingOperationRefs(input)) {
    throw new Error(
      'Durable Domain Operations cannot use graphSchema.existingRef(...) until deferred resolution lifecycle semantics are defined.',
    );
  }
  if (operation.durable && operation.execution?.atomicity === 'required') {
    throw new Error('Durable Domain Operations cannot require one Data Graph atomic boundary.');
  }
  if (operation.run && operation.implementations) {
    throw new Error('Domain Operations cannot declare both run and implementations.');
  }
  if (operation.dispatch && !operation.implementations) {
    throw new Error('Domain Operations cannot declare dispatch without implementations.');
  }
  if (operation.implementations && !operation.dispatch) {
    throw new Error('Domain Operations must declare dispatch when implementations are declared.');
  }
  const selectedImplementation =
    operation.dispatch && 'use' in operation.dispatch ? operation.dispatch.use : undefined;
  const implementation =
    operation.implementations && selectedImplementation !== undefined
      ? operation.implementations[selectedImplementation]
      : undefined;
  if (
    operation.implementations &&
    selectedImplementation !== undefined &&
    !hasOwn(operation.implementations, selectedImplementation)
  ) {
    throw new Error(
      `Domain Operation dispatch selects unknown implementation "${selectedImplementation}".`,
    );
  }
  const environmentBinding =
    operation.dispatch && 'binding' in operation.dispatch ? operation.dispatch : undefined;
  if (!operation.run && !implementation && !environmentBinding) {
    throw new Error('Domain Operations must declare run or implementations with dispatch.');
  }
  const run = implementation
    ? (input: unknown) => {
        const context = getOperationRuntimeContext();
        if (context) {
          selectOperationImplementation(context, {
            id: selectedImplementation!,
            ...(implementation.kind ? { kind: implementation.kind } : {}),
          });
        }
        return implementation.run(input);
      }
    : (operation.run ??
      (() => {
        throw new Error(
          `Domain Operation implementation binding "${environmentBinding!.binding}" has not been resolved by an Ontahi application environment.`,
        );
      }));

  const { implementation: _authoredImplementation, ...authoredOperation } =
    operation as typeof operation & {
      implementation?: DomainOperationMetadata['implementation'];
    };
  return {
    kind: 'domain-operation',
    authority: 'server',
    ...authoredOperation,
    run,
    ...(implementation
      ? {
          implementation: {
            selected: selectedImplementation!,
            ...(implementation.kind ? { kind: implementation.kind } : {}),
            selection: { kind: 'static' as const },
          },
        }
      : {}),
    input: attachOperationInputSchema(input),
  };
};

export const bindDomainOperationImplementation = <
  TOperation extends DomainOperationDeclaration<any, any, any, any>,
>(
  operationId: string,
  operation: TOperation,
  bindings: Readonly<Record<string, string>>,
): TOperation => {
  if (!operation.implementations || !operation.dispatch || !('binding' in operation.dispatch)) {
    return operation;
  }
  const binding = operation.dispatch.binding;
  if (!hasOwn(bindings, binding)) {
    throw new Error(
      `Domain Operation "${operationId}" requires environment implementation binding "${binding}".`,
    );
  }
  const selected = bindings[binding]!;
  if (!hasOwn(operation.implementations, selected)) {
    throw new Error(
      `Environment implementation binding "${binding}" selects unknown implementation "${selected}" for Domain Operation "${operationId}".`,
    );
  }
  const { run: _unresolvedRun, ...declaration } = operation;
  const resolved = defineDomainOperationImplementation({
    ...declaration,
    dispatch: { use: selected },
  });
  return {
    ...resolved,
    implementation: {
      ...resolved.implementation,
      selection: { kind: 'environment-binding', binding },
    },
  } as unknown as TOperation;
};

const defineAtomicDomainOperationImplementation = (
  operation: Omit<
    DomainOperationDeclaration<any, any, any, any>,
    'kind' | 'execution' | 'input'
  > & {
    input?: InputSchemaLike<any> | GraphSchemaFields;
    execution?: Omit<DomainOperationExecutionMetadata, 'atomicity'>;
  },
) =>
  defineDomainOperationImplementation({
    ...operation,
    execution: { ...operation.execution, atomicity: 'required' },
  });

export const defineDomainOperation = Object.assign(defineDomainOperationImplementation, {
  atomic: defineAtomicDomainOperationImplementation,
}) as DefineDomainOperation;

export const defineDomainOperationsForEntity = <
  TEntity extends { name: string } | string,
  TOperations extends DomainOperationDeclarations,
>(
  entityOrName: TEntity,
  operations: TOperations,
  defaults?: DomainOperationDefaults,
): ResolveDomainOperations<
  TEntity extends string
    ? TEntity
    : TEntity extends { name: infer TName extends string }
      ? TName
      : never,
  TOperations
> =>
  resolveDomainOperations(
    typeof entityOrName === 'string' ? entityOrName : entityOrName.name,
    materializeDomainOperationConditions(
      typeof entityOrName === 'string' ? entityOrName : entityOrName.name,
      operations,
    ),
    defaults,
  ) as ResolveDomainOperations<
    TEntity extends string
      ? TEntity
      : TEntity extends { name: infer TName extends string }
        ? TName
        : never,
    TOperations
  >;

export { materializeDomainOperationConditions } from './operation/portable-conditions.js';

type DomainOperationRunner<
  TInput extends OperationInput = OperationInput,
  TResult extends DomainOperationSuccess = DomainOperationSuccess,
  TFailure extends OperationFailure = OperationFailure,
> = (input: SemanticSelectionPublicInput<TInput>) => Promise<OperationResult<TResult, TFailure>>;

const operationRunnerCache = new WeakMap<object, DomainOperationRunner<any, any, any>>();

const normalizeDomainOperationInput = (
  operation: ResolvedDomainOperationDeclaration<any, any, any, any>,
  input: SemanticSelectionPublicInput<any>,
) =>
  normalizeGraphSchemaClientInput(operation.input, input, {
    bindSelection: selection => operationInputDataGraph.bindSelection(selection),
  }) as object;

export const inspectProjectedDomainOperationQuery = (
  operation: ResolvedDomainOperationDeclaration<any, any, any, any>,
  input: OperationInput,
  view: RecursiveEntityViewDefinition<any, any, any>,
): GraphReadSpec<any, any> => {
  if (hasExistingOperationRefs(operation.input)) {
    throw new Error(
      `Projectable operation "${operation.id}" cannot use graphSchema.existingRef(...) because query inspection does not materialize Operation participants.`,
    );
  }
  const normalizedInput = normalizeDomainOperationInput(operation, input);
  const result = invokeDomainOperationRun(
    operation.run,
    hydrateOperationInputRefs(operation, normalizedInput, undefined),
  );
  const read =
    result instanceof Selection
      ? operationInputDataGraph.bindSelection(result)
      : result instanceof GraphSelection
        ? result
        : undefined;
  if (!read) {
    throw new Error(
      `Projectable operation "${operation.id}" must return a declarative Selection before materialization.`,
    );
  }
  return read.as(view).build();
};

const executeDomainOperationRunResult = <TResult, TFailure, TInfraError>(
  result:
    | Effect.Effect<TResult, TFailure | TInfraError>
    | GraphCommand<any, any, TResult>
    | AnyDomainOperationGraphRead
    | Selection<any, any>,
  selectionExecution?: {
    view?: RecursiveEntityViewDefinition<any, any, any>;
    cardinality: 'one' | 'many';
  },
): Effect.Effect<TResult, TFailure | TInfraError> =>
  result instanceof GraphCommand
    ? Effect.sync(() =>
        getRequiredDataGraphRuntime<
          DataGraphExecutionRuntime<unknown, unknown, unknown, unknown>
        >(),
      ).pipe(
        Effect.flatMap(runtime => runtime.runCommand<TResult>(result.build())),
        Effect.orDie,
      )
    : isDomainOperationGraphRead(result) || result instanceof Selection
      ? (Effect.sync(() =>
          getRequiredDataGraphRuntime<
            DataGraphExecutionRuntime<unknown, unknown, unknown, unknown>
          >(),
        ).pipe(
          Effect.flatMap(runtime => {
            const read =
              result instanceof Selection ? operationInputDataGraph.bindSelection(result) : result;
            const spec = (
              selectionExecution?.view
                ? (read as GraphSelection<any, any>).as(selectionExecution.view).build()
                : read.build()
            ) as GraphReadSpec<any, any>;
            return selectionExecution?.cardinality === 'one'
              ? runtime.get(spec, undefined)
              : runtime.run(spec, undefined);
          }),
          Effect.orDie,
        ) as unknown as Effect.Effect<TResult, TFailure | TInfraError>)
      : result;

const resolveDomainOperationRunner = <
  TInput extends OperationInput,
  TResult extends DomainOperationSuccess,
  TFailure extends OperationFailure,
  TInfraError extends OperationRuntimeError,
>(
  operation: ResolvedDomainOperationDeclaration<TInput, TResult, TFailure, TInfraError>,
  projection?: {
    view: RecursiveEntityViewDefinition<any, any, any>;
    cardinality: 'one' | 'many';
  },
): DomainOperationRunner<TInput, TResult, TFailure> => {
  const cached = projection ? undefined : operationRunnerCache.get(operation);

  if (cached) {
    return cached as DomainOperationRunner<TInput, TResult, TFailure>;
  }

  const normalizeOperationInput = (
    input: SemanticSelectionPublicInput<TInput>,
  ): SemanticSelectionPublicInput<TInput> =>
    normalizeDomainOperationInput(operation, input) as SemanticSelectionPublicInput<TInput>;

  const runOperation = (
    input: SemanticSelectionPublicInput<TInput>,
  ): Effect.Effect<TResult | EffectSuccessPayload<TResult>, TFailure | TInfraError> =>
    materializeExistingOperationRefs(
      operation.input,
      input as object,
      getDefaultOperationRefResolver,
      unitOfWorkEntityRefInputResolutionScope,
    ).pipe(
      Effect.flatMap(materializedInput =>
        executeDomainOperationRunResult(
          invokeDomainOperationRun(operation.run, materializedInput as never),
          projection ??
            (operation.output?.kind === 'schema.selection'
              ? { cardinality: (operation.output as GraphSelectionDefinition).cardinality }
              : undefined),
        ),
      ),
    ) as Effect.Effect<TResult | EffectSuccessPayload<TResult>, TFailure | TInfraError>;

  const normalizedRunner = layer(operation.layer).operation(operation.name, runOperation, {
    defectLogMessage: operation.defectLogMessage,
    defectPublicMessage: operation.defectPublicMessage,
    extra: operation.extra,
    telemetrySpanName: operation.telemetrySpanName,
    requires: bindRequirements(operation.requires, {
      operationId: operation.id,
      description: operation.description,
      scope: operation.id,
    }),
    concerns: operation.concerns,
    conditions: operation.conditions,
    execution: operation.execution,
    cache: operation.cache,
    effects: operation.effects,
  } as never) as DomainOperationRunner<TInput, TResult, TFailure>;
  const runner = ((input: SemanticSelectionPublicInput<TInput>) =>
    normalizedRunner(normalizeOperationInput(input) as never)) as DomainOperationRunner<
    TInput,
    TResult,
    TFailure
  >;

  if (!projection) operationRunnerCache.set(operation, runner);
  return runner;
};

export const runServerDomainOperationRaw = <
  TInput extends OperationInput,
  TResult extends DomainOperationSuccess,
  TFailure extends OperationFailure,
  TInfraError extends OperationRuntimeError,
>(
  operation: ResolvedDomainOperationDeclaration<TInput, TResult, TFailure, TInfraError>,
  input: SemanticSelectionPublicInput<TInput>,
) => resolveDomainOperationRunner(operation)(input);

const isDurableOperation = (operation: ResolvedDomainOperationDeclaration<any, any, any, any>) =>
  Boolean(operation.durable);

const runDomainOperationSuccessHook = async <
  TInput extends OperationInput,
  TResult extends DomainOperationSuccess,
  TFailure extends OperationFailure,
  TInfraError extends OperationRuntimeError,
>(
  operation: ResolvedDomainOperationDeclaration<TInput, TResult, TFailure, TInfraError>,
  input: SemanticSelectionPublicInput<TInput>,
  result: OperationResult<unknown, OperationFailure>,
) => {
  if (!result.success) {
    return;
  }

  if (isDurableOperation(operation)) {
    await operation.onStarted?.({
      input: input as TInput,
      result: result as OperationResult<TaskRunRef, TFailure | TaskFailure>,
    });
  } else if (operation.onSuccess) {
    await operation.onSuccess({
      input: input as TInput,
      result: result as OperationResult<TResult, TFailure>,
    });
  }
};

export const invokeServerDomainOperation = async <
  TInput extends OperationInput,
  TResult extends DomainOperationSuccess,
  TFailure extends OperationFailure,
  TInfraError extends OperationRuntimeError,
>(
  operation: ResolvedDomainOperationDeclaration<TInput, TResult, TFailure, TInfraError>,
  input: SemanticSelectionPublicInput<TInput>,
): Promise<OperationInvocationResult<TResult, TFailure>> => {
  const result = await runServerDomainOperationRaw(operation, input);

  await runDomainOperationSuccessHook<TInput, TResult, TFailure, TInfraError>(
    operation,
    input,
    result,
  );

  return toOperationInvocationResult<TResult, TFailure>(result);
};

const resolveDurableOperationTaskId = (
  operation: ResolvedDomainOperationDeclaration<any, any, any, any>,
) => operation.durable?.taskId ?? operation.id;

export const createTaskDefinitionFromDurableDomainOperation = <
  TInput extends OperationInput,
  TResult extends DomainOperationSuccess,
>(
  operation: ResolvedDomainOperationDeclaration<TInput, TResult, any, any>,
): TaskDefinition<TInput, TResult> => {
  if (!operation.durable) {
    throw new Error(`Domain operation "${operation.id}" is not durable.`);
  }

  return {
    id: resolveDurableOperationTaskId(operation),
    input: operation.input,
    progress: operation.durable.progress,
    output: operation.durable.finalOutput,
    steps: Object.fromEntries(
      (operation.durable.steps ?? []).map(step => [step.id, step as TaskStepDefinition<any, any>]),
    ),
    execution: operation.durable.execution,
    run: ((input, context) =>
      executeDomainOperationRunResult(
        invokeDomainOperationRun(
          operation.run,
          hydrateOperationInputRefs(operation, input) as never,
          context,
        ),
      ).pipe(
        Effect.flatMap(value =>
          Effect.tryPromise({
            try: async () => {
              const normalized = normalizeEffectSuccess(value);
              await executeEffectIntents(normalized.effects);
              return normalized.data as TResult;
            },
            catch: toTaskFailure,
          }),
        ),
      )) as TaskDefinition<TInput, TResult>['run'],
  };
};

const resolveDurableOperationTrigger = <TInput extends OperationInput>(
  operation: ResolvedDomainOperationDeclaration<TInput, any, any, any>,
  input: TInput,
): TaskTrigger => {
  const durable = operation.durable;
  const declaredTrigger =
    typeof durable?.trigger === 'function' ? durable.trigger(input) : durable?.trigger;
  const { principal, delivery, requestId } = getCurrentInvocationContext() ?? {};
  const baseTrigger: TaskTrigger = declaredTrigger ?? {
    cause: delivery ? 'external_event' : principal ? 'user_request' : 'system',
    ...(principal ? { actor: { kind: principal.kind, id: principal.subject } } : {}),
  };
  const ingress = delivery
    ? { ...baseTrigger.ingress, kind: delivery.transport, deliveryId: delivery.id }
    : baseTrigger.ingress;

  return {
    ...baseTrigger,
    ...(ingress ? { ingress: { ...ingress, ...(requestId ? { requestId } : {}) } } : {}),
    ...(delivery || durable?.source
      ? {
          source: {
            ...(delivery ? { provider: delivery.provider, event: delivery.event } : {}),
            ...baseTrigger.source,
            ...durable?.source,
          },
        }
      : {}),
  };
};

const resolveDurableOperationSubject = <TInput extends OperationInput>(
  operation: ResolvedDomainOperationDeclaration<TInput, any, any, any>,
  input: TInput,
): TaskSubject | undefined => operation.durable?.subject?.(input);

type DurableOperationStart = <TInput extends OperationInput>(
  task: TaskDefinition<TInput, unknown>,
  input: TInput,
  options?: TaskStartOptions,
) => Effect.Effect<TaskRunRef, TaskFailure>;

const durableOperationRunnerCache = new WeakMap<object, DomainOperationRunner<any, any, any>>();

const resolveDurableDomainOperationRunner = <
  TInput extends OperationInput,
  TFailure extends OperationFailure,
  TInfraError extends OperationRuntimeError,
>(
  operation: ResolvedDomainOperationDeclaration<
    TInput,
    DomainOperationSuccess,
    TFailure,
    TInfraError
  >,
  startDurableOperation: DurableOperationStart,
): DomainOperationRunner<TInput, TaskRunRef, TFailure | TaskFailure> => {
  const cached = durableOperationRunnerCache.get(operation);

  if (cached) {
    return cached as DomainOperationRunner<TInput, TaskRunRef, TFailure | TaskFailure>;
  }

  const runner = layer(operation.layer).operation(
    operation.name,
    (input: TInput) =>
      Effect.suspend(() => {
        const idempotency = operation.durable?.idempotency;
        const settings = {
          trigger: resolveDurableOperationTrigger(operation, input),
          subject: resolveDurableOperationSubject(operation, input),
        };
        const task = createTaskDefinitionFromDurableDomainOperation(operation);
        if (!idempotency || idempotency.policy === 'allow-concurrent') {
          return startDurableOperation(task, input, settings);
        }
        const policy = idempotency.policy;
        if (policy !== 'reuse-running' && policy !== 'skip-if-completed') {
          return Effect.fail({
            reason: 'task_admission_unavailable',
            message: `Durable admission policy "${policy}" is unavailable.`,
          });
        }
        const invocation = getCurrentInvocationContext();
        const delivery = invocation?.delivery;
        const declaredKey = idempotency.key?.(input);
        const identity =
          declaredKey !== undefined
            ? ['declared', declaredKey]
            : delivery && ['delivery', delivery.provider, delivery.source, delivery.id];
        if (!identity) {
          return Effect.fail({
            reason: 'task_admission_key_missing',
            message: 'Durable admission requires a declared key or a trusted delivery identity.',
          });
        }
        if (!isJsonValue(identity)) {
          return Effect.fail({
            reason: 'task_admission_key_invalid',
            message: 'Durable admission identity must be JSON-serializable.',
          });
        }
        const key = createHash('sha256')
          .update(
            stringifyCanonicalJson([
              operation.id,
              executionIdentityCacheKey(invocation ?? anonymousExecutionIdentity),
              identity,
            ]),
          )
          .digest('hex');
        return startDurableOperation(task, input, { ...settings, admission: { key, policy } }).pipe(
          Effect.tap(run =>
            Effect.tryPromise(() =>
              withRuntimeSpan(
                'ontahi.task.admission',
                {
                  attributes: {
                    'ontahi.operation.id': operation.id,
                    'ontahi.task.id': run.taskId,
                    'ontahi.task.run_id': run.runId,
                    'ontahi.task.admission_key': key,
                    'ontahi.task.admission_policy': policy,
                    ...(delivery ? { 'ontahi.ingress.delivery_id': delivery.id } : {}),
                    ...(invocation?.requestId
                      ? { 'ontahi.invocation.request_id': invocation.requestId }
                      : {}),
                  },
                },
                span => markRuntimeSuccess(span, { 'ontahi.task.admission': run.admission }),
              ),
            ).pipe(Effect.catchAll(() => Effect.void)),
          ),
        );
      }),
    {
      defectLogMessage: operation.defectLogMessage,
      defectPublicMessage: operation.defectPublicMessage,
      extra: operation.extra,
      telemetrySpanName: operation.telemetrySpanName,
      requires: bindRequirements(operation.requires, {
        operationId: operation.id,
        description: operation.description,
        scope: operation.id,
      }),
      concerns: operation.concerns,
      conditions: operation.conditions,
      execution: operation.execution,
      cache: operation.cache,
      effects: operation.effects as never,
    } as never,
  ) as DomainOperationRunner<TInput, TaskRunRef, TFailure | TaskFailure>;

  durableOperationRunnerCache.set(operation, runner);
  return runner;
};

export const runConfiguredServerDomainOperationRaw = <
  TInput extends OperationInput,
  TResult extends DomainOperationSuccess,
  TFailure extends OperationFailure,
  TInfraError extends OperationRuntimeError,
>(
  operation: ResolvedDomainOperationDeclaration<TInput, TResult, TFailure, TInfraError>,
  input: TInput,
  startDurableOperation: DurableOperationStart,
) =>
  isDurableOperation(operation)
    ? resolveDurableDomainOperationRunner(
        operation as ResolvedDomainOperationDeclaration<
          TInput,
          DomainOperationSuccess,
          TFailure,
          TInfraError
        >,
        startDurableOperation,
      )(input as SemanticSelectionPublicInput<TInput>)
    : resolveDomainOperationRunner(operation)(input as SemanticSelectionPublicInput<TInput>);

export const invokeConfiguredServerDomainOperation = async <
  TInput extends OperationInput,
  TResult extends DomainOperationSuccess,
  TFailure extends OperationFailure,
  TInfraError extends OperationRuntimeError,
>(
  operation: ResolvedDomainOperationDeclaration<TInput, TResult, TFailure, TInfraError>,
  input: TInput,
  startDurableOperation: DurableOperationStart,
): Promise<OperationInvocationResult<TResult | TaskRunRef, TFailure | TaskFailure>> => {
  const result = await runConfiguredServerDomainOperationRaw(
    operation,
    input,
    startDurableOperation,
  );

  await runDomainOperationSuccessHook<TInput, TResult, TFailure, TInfraError>(
    operation,
    input as SemanticSelectionPublicInput<TInput>,
    result,
  );

  return toOperationInvocationResult<TResult | TaskRunRef, TFailure | TaskFailure>(result);
};

export const invokeConfiguredProjectedDomainOperation = async (
  operation: ResolvedDomainOperationDeclaration<any, any, any, any>,
  input: OperationInput,
  projection: {
    view: RecursiveEntityViewDefinition<any, any, any>;
    cardinality: 'one' | 'many';
  },
): Promise<OperationInvocationResult> => {
  if (isDurableOperation(operation)) {
    throw new Error(`Durable operation "${operation.id}" cannot return a projectable Selection.`);
  }
  const result = await resolveDomainOperationRunner(operation, projection)(input);
  await runDomainOperationSuccessHook(operation, input, result);
  return toOperationInvocationResult(result);
};

export type DomainOperationPermissionResult =
  | {
      allowed: true;
    }
  | {
      allowed: false;
      reason: string;
      message: string;
    };

export const checkServerDomainOperationPermission = async (
  operation: ResolvedDomainOperationDeclaration<any, any, any, any>,
  input: unknown,
): Promise<DomainOperationPermissionResult> => {
  const requirements = bindRequirements(operation.requires, {
    operationId: operation.id,
    description: operation.description,
    scope: operation.id,
  });

  if (!requirements?.length) {
    return {
      allowed: true,
    };
  }

  const inputRecord = toContextRecord(input as OperationInput);
  const parentContext = getOperationRuntimeContext();
  const invocationContext = getCurrentInvocationContext();
  const context = {
    scope: operation.id,
    telemetrySpanName: `${operation.id}.permission`,
    input: inputRecord,
    extra: inputRecord,
    resources:
      parentContext?.resources ?? invocationContext?.resources ?? new Map<string, unknown>(),
  };
  const effect = Effect.forEach(
    requirements,
    requirement => requirement.run(input as OperationInput),
    {
      concurrency: 1,
      discard: true,
    },
  );

  const result = await operationRuntimeContextStorage.run(context, () =>
    runServerOperation(effect, {
      scope: operation.id,
      telemetrySpanName: `${operation.id}.permission`,
      defectLogMessage: `Unexpected failure while checking ${operation.id} permissions`,
      defectPublicMessage: 'Failed to check permissions',
      extra: inputRecord,
    }),
  );

  return result.success
    ? {
        allowed: true,
      }
    : {
        allowed: false,
        reason: result.reason,
        message: result.message,
      };
};

export type { DomainOperationBridgeMetadata };
