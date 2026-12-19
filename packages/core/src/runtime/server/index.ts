export {
  assistant,
  type AssistantConversation,
  type AssistantConversationProgress,
  type AssistantInputBinding,
  type AssistantInputDefinition,
  type AssistantInputRequest,
  type AssistantInputTool,
  type AssistantReply,
  type AssistantTextPart,
  type AssistantTurnEngine,
  type AssistantTurnUpdate,
  type AssistantTurnOutcome,
} from './assistant/index.js';
export { applyLayerConcerns, combineConcerns } from './concerns.js';
export {
  createArchitectureAppFacade,
  type ArchitectureAppFacade,
  type ArchitectureMergedNamespace,
  type ArchitectureNamespaceOverride,
  type RegisteredArchitecture,
} from './app-facade.js';
export {
  defineOntahiApplication,
  type DefineOntahiApplicationFromEntitiesOptions,
  type DefineOntahiApplicationOptions,
  type OntahiApplication,
} from './application.js';
export {
  createApplicationRuntimeProtocol,
  type ApplicationRuntimeProtocol,
  type ApplicationRuntimeGraphCommandPolicy,
  type ApplicationRuntimeProtocolOptions,
  type ApplicationRuntimePolicy,
} from './runtime-protocol.js';
export {
  ontahi,
  type ApplicationGraphReadObserverFactory,
  type ApplicationGraphReadDispatcherFactory,
  type ApplicationGraphCommandDispatcherFactory,
  type OntahiBinderApp,
  type ComposedOntahiApplication,
  type GraphReadableOntahiApplication,
  type GraphObservableOntahiApplication,
  type GraphCommandableOntahiApplication,
  type OntahiApplicationBuilder,
  type OntahiCapabilities,
  type OntahiOptions,
} from './ontahi.js';
export {
  bindOntahiEntity,
  entity,
  entityModule,
  entityModuleWithCapabilities,
  getOntahiSemanticEntities,
  isOntahiEntityDeclaration,
  operationGroup,
  relation,
  relationConstraint,
  relationModule,
  relationModuleWithCapabilities,
  resolveOntahiEntityReferences,
  semanticEntityRef,
  type AnyOntahiEntityDeclaration,
  type BoundOntahiEntity,
  type BoundOntahiEntityDeclaration,
  type OntahiEntityBindingContext,
  type OntahiEntityCommandCatalog,
  type OntahiEntityCommands,
  type OntahiEntityConfig,
  type OntahiEntityContract,
  type OntahiEntityDeclaration,
  type OntahiEntityModule,
  type OntahiEntityOperationContext,
  type OntahiOperationGroup,
  type OntahiOperationGroupContext,
  type OntahiOperationGroupDeclaration,
  type OntahiRelationDeclaration,
  type OntahiRelationModule,
  type OntahiSemanticEntityRef,
  type OntahiSemanticEntityTarget,
} from './entity.js';
export {
  DATA_GRAPH_RUNTIME_RESOURCE_KEY,
  getCurrentDataGraphRuntime,
  getRequiredDataGraphRuntime,
  getRequiredDataGraphRuntimeEffect,
  withDataGraphTransaction,
  withDataGraph,
  type WithDataGraphOptions,
} from './data-graph.js';
export {
  createDataGraphArchitectureAdapter,
  type DataGraphArchitectureAdapterOptions,
} from './data-graph-app-adapter.js';
export {
  collectFeaturesFromGraph,
  collectFeaturesFromGraphOperations,
  deriveFeatureProviderKey,
  type CollectFeaturesFromGraphOptions,
  type Feature,
  type GraphFeatureOperation,
} from './features.js';
export {
  contract,
  contractFromGraphSchema,
  contractFromTypia,
  contractFromZod,
  contractFromValidation,
  createTypiaValidationMessageFormatter,
  typiaFieldMessage,
  type CreateTypiaValidationMessageFormatterOptions,
  type ContractFromGraphSchemaOptions,
  type ContractFromTypiaOptions,
  type ContractFromZodOptions,
  type ContractFromValidationOptions,
  type TypiaRequiredStringMessageOptions,
  type TypiaFieldMessageRule,
  type ValidationResult,
} from './concerns/contract.js';
export type {
  ContractCheckFailure,
  OpaqueOperationContracts,
  ContractPostCheck,
  ContractPreCheck,
} from './concerns/contract-types.js';
export {
  getDefaultDefectLogMessage,
  getDefaultDefectPublicMessage,
  getLayerScope,
} from './scope.js';
export {
  architecture,
  getArchitecture,
  getArchitectureEffectors,
  resolveArchitectureLayerDefaults,
} from './architecture-registry.js';
export {
  deriveArgsInputRecord,
  getServerContextResources,
  getOrCreateServerContextResource,
  memoizeInServerContext,
  getOperationRuntimeContext,
  getCurrentOperationExecutionAttempt,
  getRequiredOperationRuntimeContext,
  operationRuntimeContextStorage,
  serverContext,
  toContextRecord,
} from './context.js';
export {
  declareGraphMutation,
  declareSelectionChange,
  getCurrentUnitOfWork,
  getRequiredUnitOfWork,
  withChildUnitOfWork,
  type ChildUnitOfWorkOptions,
  type CommittedMutationCommit,
  type CommittedMutationDelivery,
  type UnitOfWork,
  type UnitOfWorkMutationJournalApi,
  type UnitOfWorkRefResolutionApi,
  type UnitOfWorkRefResolutionOptions,
} from './unit-of-work.js';
export {
  createContextResourceApi,
  createServerRuntimeResources,
  getOrCreateContextResource,
  type ServerContextResourceApi,
  type ServerRuntimeResourceMap,
} from './context-resources.js';
export {
  authenticated,
  getCurrentPrincipal,
  requirePrincipal,
  type AuthenticatedRequirementOptions,
  type RequirePrincipalOptions,
} from './authentication.js';
export {
  getCurrentInvocationContext,
  withInvocationContext,
  type InvocationContext,
  type InvocationContextInput,
  type InvocationDelivery,
  type Principal,
} from './invocation-context.js';
export {
  getCurrentSemanticExecutionContext,
  type SemanticExecutionContext,
  type SemanticExecutionOrigin,
  type SemanticExecutionSubject,
} from './semantic-execution.js';
export {
  withModelResourceLimits,
  type ModelResourceAdmission,
  type ModelResourceLimits,
} from './model/resource-governance.js';
export {
  withServiceResourceAttempt,
  type ServiceResourceAttemptOptions,
} from './service/resource-attempt.js';
export {
  ServiceResourceExhaustedError,
  withServiceResourceLimits,
  type ServiceResourceAdmission,
  type ServiceResourceLimits,
} from './service/resource-governance.js';
export {
  ResourceQuota,
  ServiceResourceQuotaExhaustedError,
  withServiceResourceQuota,
  type ServiceResourceQuotaBinding,
} from './service/resource-quota.js';
export {
  getCurrentResourceEvidenceDisclosure,
  projectCurrentResourceEvidence,
  projectResourceEvidence,
  recordModelResourceUsage,
  recordServiceResourceAttempt,
  toModelCommandResourceEvidence,
  withResourceEvidence,
} from './resource-evidence.js';
export {
  resolveResourceBinding,
  resourceBinding,
  ResourceBindingNotConfiguredError,
  ResourceBindingResolutionError,
  type ResourceBindingReference,
  type ResourceBindingRegistry,
  type ResourceBindingResolutionContext,
  type ResourceBindingResolver,
} from './resource-binding.js';
export type {
  RateLimitResult,
  ServerRuntimeConfig,
  ServerRuntimeDiagnostics,
  ServerRuntimeMutationJournalConfig,
  ServerRuntimeRateLimitAdapter,
  ServerRuntimeReportingAdapter,
  ServerRuntimeTelemetryAdapter,
  ServerRuntimeTelemetryInput,
} from './config-types.js';
export {
  configureServerRuntime,
  getServerRuntimeConfig,
  resetServerRuntimeForTests,
} from './config.js';
export {
  createServerRuntimeTelemetryAdapter,
  getRuntimeTelemetryAttributes,
  markRuntimeFailure,
  markRuntimeSuccess,
  traceRuntimeEffect,
  withRuntimeSpan,
} from './telemetry.js';
export {
  toOperationInvocationResult,
  operationInputInvalid,
  operationRejected,
  readOperationSuccessValue,
  toOperationValidationIssues,
  type OperationErrored,
  type OperationFailed,
  type OperationInputInvalid,
  type OperationInvocationResult,
  type OperationRejected,
  type OperationSuccess,
  type OperationValidationIssue,
} from './operation-result.js';
export {
  createOperationInvocationDispatcher,
  type CreateOperationInvocationDispatcherOptions,
  type OperationInvocationExecutor,
  type OperationInvocationOperation,
  type OperationInvocationResolver,
  type OperationPermissionChecker,
} from './operation-invocation.js';
export { layer, operation, runServerOperation } from './dsl.js';
export {
  defineDomainOperation,
  defineDomainOperationsForEntity,
  operationBinding,
  checkServerDomainOperationPermission,
  createTaskDefinitionFromDurableDomainOperation,
  invokeConfiguredServerDomainOperation,
  invokeServerDomainOperation,
  runConfiguredServerDomainOperationRaw,
  runServerDomainOperationRaw,
  type DomainOperationBridgeMetadata,
  type DomainOperationCacheMetadata,
  type DomainOperationDeclaration,
  type DomainOperationDeclarations,
  type DomainOperationEffectsMetadata,
  type DomainOperationImplementation,
  type DomainOperationImplementationDispatch,
  type DomainOperationEnvironmentBinding,
  type DomainOperationImplementations,
  type HydratedEntityRef,
  type HydratedOperationInput,
  type HydratedSemanticSelection,
  type DomainOperationRun,
  type DomainOperationSuccess,
  type DomainOperationPermissionResult,
  type ResolvedDomainOperationDeclaration,
} from './domain-operations.js';
export {
  createOperationFailure,
  createPersistenceFailedError,
  failOperation,
  isOperationFailure,
  isOperationRuntimeError,
  reportOperationError,
  reportOperationWarning,
} from './failures.js';
export {
  attempt,
  attemptEvent,
  event,
  executeEffectIntents,
  isEffectSuccessPayload,
  normalizeEffectSuccess,
  run,
  tryEffect,
  withEffects,
} from './intents.js';
export {
  createEventApplication,
  EventIngressValidationError,
  createInMemoryEventRuntime,
  defineEvent,
  eventEgressSubscription,
  eventDeclaration,
  isEventEmission,
  reflectEventDeclaration,
  normalizeDurableEventDeliverySettlement,
  normalizeDurableEventDeliveryInspectionQuery,
  MAX_DURABLE_EVENT_DELIVERY_INSPECTION_LIMIT,
  requireDurableEventDelivery,
  requireDurableEventDeliveryInspection,
  processNextEventEgressDelivery,
  registerEventEgressSubscription,
  validateEventEmission,
  verifyDurableEventRuntimeConformance,
  type AnyEventDeclaration,
  type EventApplication,
  type EventCausation,
  type EventDeclaration,
  type EventDelivery,
  type EventDeliveryClaim,
  type EventDeliveryFor,
  type EventEgressAttempt,
  type EventEgressAttemptEvidence,
  type EventEgressAttemptOutcome,
  type EventEgressProcessResult,
  type EventEgressSubscription,
  type EventEgressTransport,
  type EventEmission,
  type EventOccurrence,
  type EventOccurrenceFor,
  type EventPayload,
  type EventRuntime,
  type EventRuntimeCapabilities,
  type DurableEventDeliveryCapability,
  type DurableEventDeliveryInspection,
  type DurableEventDeliveryInspectionCapability,
  type DurableEventDeliveryInspectionQuery,
  type DurableEventDeliveryState,
  type DurableEventDeliverySettlement,
  type DurableEventRuntimeConformanceHarness,
  type DurableEventSubscription,
  type NormalizedDurableEventDeliverySettlement,
  type EventSubscriber,
  type EventSubscription,
  type InMemoryEventRuntimeOptions,
  type IngressEventCausation,
  type MutationEventCausation,
  type OperationEventCausation,
  type ProcessNextEventEgressDeliveryOptions,
  type ReflectedEventDeclaration,
} from './events/index.js';
export { publishEventAtomically } from './events/atomic-publication.js';
export type {
  EffectIntent,
  Effectors,
  EffectSuccessPayload,
  EventEffectIntent,
  RunEffectIntent,
  TryEffectIntent,
  UnwrapEffectSuccess,
} from './effect-intents/types.js';
export {
  reportExpectedFailure,
  serializeExpectedFailure,
  serializeFailure,
} from './operation/result.js';
export {
  ExternalDependencyFailedError,
  PersistenceFailedError,
  type EffectFailureKind,
  type FailureResult,
  type OperationFailure,
  type OperationInfraError,
  type OperationResult,
  type OperationRuntimeError,
  type SuccessResult,
} from './operation/types.js';
export { RateLimitExceededError, byRequester, input, rateLimit } from './concerns/rate-limit.js';
export type { RateLimitPolicy } from './concerns/rate-limit-policy.js';
export {
  buildRateLimitCounterKey,
  createInMemoryRateLimitCounterStore,
  createStoreBackedRateLimitAdapter,
  getRateLimitPolicyId,
  parseRateLimitWindowToSeconds,
  type AcquireRateLimitErrorContext,
  type CreateStoreBackedRateLimitAdapterOptions,
  type RateLimitCounterStore,
  type ReleaseRateLimitErrorContext,
} from './rate-limit-adapter.js';
export { combineRequirements } from './requirements.js';
export { runServerEffect } from './runtime-effect.js';
export {
  createInMemoryTaskStorage,
  verifyTaskStorageConformance,
  createInProcessTaskExecutor,
  createInProcessTaskRuntime,
  defineIdempotentTaskEffect,
  effect,
  defineTaskExecution,
  defineTaskExecutionStep,
  createConfiguredTaskFacade,
  defineTask,
  defineTaskStep,
  createSystemTaskTrigger,
  createUserTaskTrigger,
  getTaskSnapshot,
  invalidTaskDefinitionFailure,
  listRecentTasks,
  observeTaskRun,
  respondToTaskInteraction,
  normalizeTaskTrigger,
  inProcessTasks,
  startTask,
  taskTriggerActorMatches,
  validateTaskInput,
  validateTaskStepInput,
  type InProcessTaskExecutorOptions,
  type InProcessTaskRuntimeOptions,
  type InProcessTasksOptions,
  type TaskActor,
  type TaskApprovalDecision,
  type TaskApprovalInteractionRequest,
  type TaskApprovalInteractionResponse,
  type TaskApprovalProposal,
  type TaskChoiceInteractionOption,
  type TaskChoiceInteractionRequest,
  type TaskChoiceInteractionResponse,
  type TaskConfig,
  type TaskContext,
  type TaskDeclarations,
  type TaskDefinition,
  type TaskDefinitionDeclaration,
  type TaskEffectLookup,
  type TaskExecutionDefinition,
  type TaskExecutionMetadata,
  type TaskExecutionInteractionRequest,
  type TaskExecutionState,
  type TaskExecutionStepContext,
  type TaskExecutionStepDefinition,
  type TaskExecutionTransition,
  type TaskExecutor,
  type TaskFailure,
  type TaskInteractionContext,
  type TaskInteractionResponse,
  type TaskInteractionResponseContext,
  type TaskMethod,
  type TaskMethods,
  type TaskRunCreateInput,
  type TaskRunEntity,
  type TaskRunIdentity,
  type TaskRunListItem,
  type TaskRunRef,
  type TaskRunSource,
  type TaskPendingApprovalInteraction,
  type TaskPendingChoiceInteraction,
  type TaskPendingInteraction,
  type TaskRuntimeRef,
  type TaskSnapshot,
  type TaskStartAdmission,
  type TaskStartOptions,
  type TaskStorage,
  type TaskStorageConformanceHarness,
  type TaskStorageControl,
  type TaskStorageEngine,
  type TaskStatus,
  type TaskStepDeclarations,
  type TaskStepDefinition,
  type TaskStepInput,
  type TaskStepRegistry,
  type TaskStepResult,
  type TaskSubject,
  type TaskTrigger,
  type TaskRuntime,
  TaskRun,
  TaskRunByIdentity,
  createInMemoryTaskRunProjection,
  getInMemoryTaskRunProjection,
  type TaskRunProjection,
} from './tasks.js';
export { failIfError, fromNullable, fromValueOrPromise } from './values.js';
export type {
  LayerConcern,
  LayerConcernRuntime,
  LayerEffectOptions,
  LayerOptions,
  LayerScopedOptions,
} from './layer-types.js';
export type { ArchitectureDefinition, ArchitectureLayerDefaults } from './architecture-types.js';
export type {
  OperationExecutionAttempt,
  OperationRuntimeContext,
  ServerOperationContext,
} from './context-types.js';
export type {
  LayerOperationOptions,
  OperationCacheConfig,
  OperationEffectsConfig,
  OperationOptions,
  OperationRunner,
  RunServerOperationOptions,
} from './operation/options-types.js';
export type {
  OperationFeatureRequirement,
  OperationInput,
  OperationRequirement,
  OperationRequirementBindingContext,
} from './operation/requirement-types.js';
export { valueRef } from './operation/value-ref.js';
export type {
  BoundRuntimeValueRefs,
  RuntimeValueRefDeclaration,
  RuntimeValueRefDeclarations,
  ServerRuntimeValueRef,
} from './operation/value-ref.js';
export {
  parseModelInterpretation,
  ModelInterpretationError,
  interpretModelRequest,
  validateModelInvocation,
  type ModelInterpretationValue,
  type ModelRequest,
  type ModelProvider,
  type ModelOperationExposure,
} from './model/interpretation.js';
export {
  createModelOperationExecutor,
  modelOperation,
  type CreateModelOperationExecutorOptions,
  type ModelOperationContract,
  type ModelOperationExecutionFailure,
  type ModelOperationExecutionRequest,
  type ModelOperationExecutor,
  type ModelOperationOptions,
  type ModelProviderResolver,
} from './model/operation-executor.js';
export {
  createModelCommandRuntime,
  type CreateModelCommandRuntimeOptions,
  type ModelCommandCanonicalRequest,
  type ModelCommandRuntime,
  type ModelCommandPreparation,
  type ModelCommandScope,
  type ModelCommandBinding,
  type PreparedModelCommandRuntime,
} from './model/command/runtime.js';
export {
  createTaskBackedModelCommandRuntime,
  createModelCommandTask,
  type CreateTaskBackedModelCommandRuntimeOptions,
  type CreateModelCommandTaskOptions,
  type ModelCommandApprovalPresentation,
  type ModelCommandTaskHost,
} from './model/command/task.js';
export {
  createApplicationModelCommandRuntime,
  type ApplicationModelGraphAffordanceContext,
  type ApplicationModelGraphCommandAffordance,
  type ApplicationModelGraphReadAffordance,
  type ApplicationModelGraphReadNarrowing,
  type ApplicationModelGraphReadPresentation,
  type ApplicationModelGraphReadPresentationContext,
  type ApplicationModelScope,
  type ApplicationModelScopeAccess,
  type CreateApplicationModelCommandRuntimeOptions,
} from './model/command/application-runtime.js';
export {
  createAnthropicModelProvider,
  type AnthropicModelProviderOptions,
} from './model/providers/anthropic.js';
export {
  createDeepSeekModelProvider,
  type DeepSeekModelProviderOptions,
} from './model/providers/deepseek.js';
export {
  createOpenAIModelProvider,
  type OpenAIModelProviderOptions,
} from './model/providers/openai.js';
export {
  createOllamaModelProvider,
  type OllamaModelProviderOptions,
} from './model/providers/ollama.js';
export { submitModelCommandProtocol } from './model/command/protocol.js';

export type { ModelGraphCommandExposure } from './model/command/graph.js';
export {
  createModelEntityMutationExposure,
  type ModelEntityMutationExposureOptions,
} from './model/command/entity-mutation.js';
export type { ModelGraphReadExposure, ModelGraphReadResult } from './model/read/graph.js';
export type { ModelEntityCandidate, ModelEntityMatch } from './model/read/application.js';
export type { ModelOperationApplicationProposal } from './model/application/operation.js';
export {
  createModelGraphReadExposure,
  type ModelGraphReadExposureOptions,
} from './model/read/exposure.js';

export {
  createReplicatedEntitySourceRunner,
  orderReplicatedEntityPublications,
  prepareReplicatedEntityPublication,
  prepareReplicatedEntityPublicationGroup,
  readReplicatedEntityDependencies,
  type ReplicatedEntityCollectionSource,
  type ReplicatedEntityDeclaration,
} from './replicated-entity.js';
export { createReplicatedEntityReconciliationOperation } from './replicated-reconciliation.js';
export {
  defineDerivedEntityVariant,
  type DerivedEntityVariantStorage,
} from './derived-entity-variant.js';

export type {
  AssistantChatModel,
  ModelChatMessage,
  ModelAssistantMessage,
  ModelToolDefinition,
  ModelToolCall,
} from './model/chat.js';
