export { resolveUnitOfWork, type UnitOfWork } from './common/unit-of-work.js';
export { defineDomainOperationImplementation, defineOperation } from './operation/definition.js';
export { materializeExistingOperationRefs } from './operation/ref.js';
export { failOperation } from './operation/failure.js';
export { safeParseUnknownGraphSchema } from '../computation/schema/zod.js';
export {
  liftEntityReferenceRecord,
  lowerEntityReferenceRecord,
} from '../computation/entity-reference/lowering.js';
export { resolveGraphReadRequest } from './protocol/read/protocol.js';
export { notifyInMemoryGraphRestored } from './storage/in-memory/observation.js';
export type { EntityRefInputResolutionScope } from '../computation/entity-reference/input-normalization.js';
export type { EntityRefInputResolver } from '../model/entity/ref/input.js';
import type { defineDomainOperationImplementation } from './operation/definition.js';
export type ImmediateOperation = ReturnType<typeof defineDomainOperationImplementation>;

export { executeEntityMutationLifecycle } from './entity-mutation/lifecycle.js';

export {
  currentOperationExecutionContext,
  withOperationExecutionContext,
} from './operation-execution-context.js';
export {
  executeTaskCheckpointStep,
  taskTimerDueAtMs,
} from './server/tasks/execute-checkpoint-step.js';
export type { TaskDefinition, TaskExecutionCheckpoint } from './server/tasks/types.js';

export { captureRuntimeTraceContext, traceRuntimeEffect } from './server/telemetry.js';

export {
  applyTaskRunSourcePatch,
  createTaskStorageAdapter,
} from './server/tasks/storage-adapter.js';
export {
  duplicateTaskRunFailure,
  taskInteractionAccessDeniedFailure,
  missingTaskRunFailure,
  toTaskFailure,
} from './server/tasks/failures.js';
export { normalizeTaskTrigger } from './server/tasks/triggers.js';
export type {
  TaskRunCreateInput,
  TaskRunIdentity,
  TaskRunSource,
  TaskStorage,
  TaskStartAdmission,
} from './server/tasks/types.js';
export { projectTaskSnapshot } from './server/tasks/memory-store.js';
export type { TaskFailure, TaskSnapshot } from './server/tasks/types.js';

export {
  materializeTaskExecutionInteraction,
  isTaskExecutionState,
  validateTaskInteractionResponse,
} from './server/tasks/execution-interactions.js';
export type {
  TaskInteractionResponse,
  TaskInteractionResponseContext,
} from './server/tasks/types.js';

export {
  eventWaitMatchesOccurrence,
  materializeTaskEventWait,
  pollTaskEventWait,
  pollTaskEventDelivery,
  requireTaskEventDelivery,
  taskEventWaitSubscriptionId,
  type TaskEventWaitDelivery,
} from './server/tasks/event-waits.js';
export { defineEvent, validateEventEmission } from './server/events/declaration.js';
export type {
  AnyEventDeclaration,
  DurableEventSubscription,
  EventDeliveryClaim,
  EventEmission,
  EventOccurrence,
  EventRuntime,
} from './server/events/types.js';
export { runTaskRetryAttempt } from './server/tasks/retry-attempt.js';

export {
  reconcileTaskEffect,
  type TaskEffectLookup,
} from './server/tasks/reconcile-task-effect.js';

export {
  deferredTaskRuntimeName,
  defineTask,
  defineTaskExecution,
  defineTaskExecutionStep,
} from './server/tasks/definitions.js';
