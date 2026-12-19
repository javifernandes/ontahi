import type { JsonValue } from '../value/json.js';
import { isRecord } from '../value/object.js';

import type { CommittedMutationSet } from './mutation/impact.js';

export type OperationValidationIssue = {
  path?: string;
  message: string;
  code?: string;
};

export type OperationSuccess<TOutput = unknown> = {
  ok: true;
  kind: 'success';
  value: TOutput;
};

export type OperationInputInvalid = {
  ok: false;
  kind: 'input_invalid';
  executed: false;
  message: string;
  issues: OperationValidationIssue[];
};

export type OperationRejected = {
  ok: false;
  kind: 'rejected';
  executed: false;
  reason: string;
  message: string;
  details?: Record<string, unknown>;
};

export type OperationFailed<TFailure = unknown> = {
  ok: false;
  kind: 'failed';
  executed: true;
  failure: TFailure;
  message: string;
};

export type OperationErrored = {
  ok: false;
  kind: 'errored';
  executed: 'unknown';
  message: string;
  errorType?: string;
};

export type OperationInvocationResult<TOutput = unknown, TFailure = unknown> =
  | OperationSuccess<TOutput>
  | OperationInputInvalid
  | OperationRejected
  | OperationFailed<TFailure>
  | OperationErrored;

const omitSuccess = (value: Record<string, unknown>) => {
  const { success: _success, ...rest } = value;

  return rest;
};

export const readOperationSuccessValue = (result: unknown): unknown => {
  if (!isRecord(result)) {
    return result;
  }

  if (result.success !== true) {
    return result;
  }

  if ('data' in result) {
    return result.data;
  }

  const payload = omitSuccess(result);

  return Object.keys(payload).length > 0 ? payload : undefined;
};

export const operationInputInvalid = (
  message: string,
  issues: OperationValidationIssue[],
): OperationInputInvalid => ({
  ok: false,
  kind: 'input_invalid',
  executed: false,
  message,
  issues,
});

export const toOperationValidationIssues = (error: unknown): OperationValidationIssue[] => {
  if (!isRecord(error) || !Array.isArray(error.issues)) {
    return [{ message: 'Input does not match the operation schema.' }];
  }

  return error.issues.map(issue => {
    if (!isRecord(issue)) {
      return { message: 'Input does not match the operation schema.' };
    }

    const path = Array.isArray(issue.path) ? issue.path.map(String).join('.') : undefined;

    return {
      ...(path ? { path } : {}),
      message: typeof issue.message === 'string' ? issue.message : 'Invalid input.',
      ...(typeof issue.code === 'string' ? { code: issue.code } : {}),
    };
  });
};

export const operationRejected = (
  reason: string,
  message: string,
  details?: Record<string, unknown>,
): OperationRejected => ({
  ok: false,
  kind: 'rejected',
  executed: false,
  reason,
  message,
  ...(details ? { details } : {}),
});

export const toOperationInvocationResult = <TOutput = unknown, TFailure = unknown>(
  result: unknown,
): OperationInvocationResult<TOutput, TFailure> => {
  if (!isRecord(result) || typeof result.success !== 'boolean') {
    return {
      ok: true,
      kind: 'success',
      value: result as TOutput,
    };
  }

  if (result.success) {
    return {
      ok: true,
      kind: 'success',
      value: readOperationSuccessValue(result) as TOutput,
    };
  }

  const message =
    typeof result.message === 'string'
      ? result.message
      : typeof result.error === 'string'
        ? result.error
        : 'Operation failed.';

  return {
    ok: false,
    kind: 'failed',
    executed: true,
    message,
    failure: result as TFailure,
  };
};

export type TaskStatus = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';

export type TaskSubject = {
  type: string;
  id: string;
};

export type TaskActor = {
  kind: 'user' | 'integration' | 'service' | 'system';
  id?: string;
  issuer?: string;
};

export type TaskTrigger = {
  cause: 'user_request' | 'schedule' | 'external_event' | 'internal_task' | 'system';
  actor?: TaskActor;
  ingress?: {
    kind: 'server_action' | 'http' | 'websocket' | 'cron' | 'queue' | 'workflow' | 'cli';
    requestId?: string;
    deliveryId?: string;
    connectionId?: string;
    scheduleId?: string;
    parentRunId?: string;
  };
  source?: {
    provider?: string;
    event?: string;
  };
};

export type TaskRuntimeRef = {
  name: string;
  runId?: string;
  submissionPending?: boolean;
  submissionProtocol?: 'journal-v1';
  /** Private provider request. Never include it in Task list projections. */
  submissionJournal?: { runId: string; payload: string };
  /** A publisher may have committed an effect that still needs reconciliation. */
  publicationPending?: boolean;
  executionLease?: { token: string; expiresAt: string };
};

export type TaskRunRef = {
  taskId: string;
  runId: string;
  status: TaskStatus;
  subject?: TaskSubject;
  admission?: 'created' | 'reused' | 'already-completed' | 'reconciliation-required';
};

export type TaskRunIdentity = Pick<TaskRunRef, 'taskId' | 'runId'>;

export type TaskChoiceInteractionOption = {
  id: string;
  label: string;
};

export type TaskPendingChoiceInteraction = {
  id: string;
  kind: 'choice';
  prompt: string;
  options: ReadonlyArray<TaskChoiceInteractionOption>;
  createdAt: string;
};

export type TaskInputValue = string | number | boolean | null;

export type TaskInputDescriptor =
  | { type: 'string'; nullable?: true }
  | { type: 'number'; nullable?: true }
  | { type: 'boolean'; nullable?: true }
  | { type: 'enum'; values: readonly TaskInputValue[]; nullable?: true };

export type TaskInputValueFor<TInput extends TaskInputDescriptor> =
  | (TInput extends { type: 'string' }
      ? string
      : TInput extends { type: 'number' }
        ? number
        : TInput extends { type: 'boolean' }
          ? boolean
          : TInput extends { type: 'enum'; values: readonly (infer TValue)[] }
            ? TValue
            : never)
  | (TInput extends { nullable: true } ? null : never);

export type TaskPendingInputInteraction = {
  id: string;
  kind: 'input';
  prompt: string;
  input: TaskInputDescriptor;
  createdAt: string;
};

export type TaskApprovalProposal = {
  id: string;
  summary: string;
  requests: ReadonlyArray<JsonValue>;
};

export type TaskPendingApprovalInteraction = {
  id: string;
  kind: 'approval';
  prompt: string;
  proposal: TaskApprovalProposal;
  createdAt: string;
};

export type TaskPendingInteraction =
  | TaskPendingChoiceInteraction
  | TaskPendingInputInteraction
  | TaskPendingApprovalInteraction;

export type TaskPendingEventWait = {
  id: string;
  kind: 'event';
  eventId: string;
  eventVersion: number;
  correlation?: Readonly<Record<string, JsonValue>>;
  createdAt: string;
  timeoutAt?: string;
  onTimeout?: 'continue';
};

export type TaskWaitingOn =
  | { kind: 'interaction'; interaction: TaskPendingInteraction }
  | TaskPendingEventWait
  | { kind: 'timer'; dueAt: string };

export type TaskChoiceInteractionResponse = {
  interactionId: string;
  optionId: string;
};

export type TaskInputInteractionResponse = {
  interactionId: string;
  value: TaskInputValue;
};

export type TaskApprovalInteractionResponse = {
  interactionId: string;
  decision: 'approve' | 'reject';
  reason?: string;
};

export type TaskInteractionResponse =
  | TaskChoiceInteractionResponse
  | TaskInputInteractionResponse
  | TaskApprovalInteractionResponse;

export type TaskExecutionCheckpoint = {
  version: 1;
  state: JsonValue;
  interaction?: TaskPendingInteraction;
  response?: TaskInteractionResponse;
  eventWait?: TaskPendingEventWait;
  timer?: { dueAtMs: number; id?: string };
  /** The timer was claimed, but its continuation has not yet checkpointed progress. */
  timerResume?: true;
  eventOccurrence?: import('./server/events/types.js').EventOccurrence;
  eventResume?: TaskEventResume;
  /** The delivery and checkpoint were committed in one transaction. */
  eventSettled?: true;
};

export type TaskEventResume = {
  kind: 'event';
  waitId: string;
  eventId: string;
  eventVersion: number;
  occurrenceId: string;
  occurredAt: string;
  deliveryId: string;
  subscriptionId: string;
  attempt: number;
  claimId: string;
  consumerId: string;
  leaseExpiresAt: string;
  ingress?: {
    provider: string;
    receivedAt: string;
    event?: string;
    deliveryId?: string;
  };
};

export type TaskInteractionResponseContext = {
  actor: TaskActor;
};

export type TaskExecutionMetadata = {
  committedMutations: CommittedMutationSet;
  /** Stable identity for the terminal commit represented by committedMutations. */
  mutationCommitId?: string;
};

export type TaskSnapshot<TResult = unknown> = {
  taskId: string;
  runId: string;
  status: TaskStatus;
  subject?: TaskSubject;
  createdAt?: string;
  startedAt?: string;
  updatedAt: string;
  completedAt?: string;
  progress?: {
    phase?: string;
    message?: string;
    percent?: number;
    resourceEvidence?: Extract<ResourceEvidence, { visibility: 'summary' }>;
  };
  interaction?: TaskPendingInteraction;
  waitingOn?: TaskWaitingOn;
  resumedBy?: TaskEventResume;
  error?: {
    code: string;
    message: string;
  };
  result?: TResult;
  executionMetadata?: TaskExecutionMetadata;
};

export type TaskRunSource = TaskSnapshot & {
  /** Private enqueue trace context and durable execution count. */
  enqueueTrace?: { traceId: string; spanId: string; traceFlags: number };
  executionOrdinal?: number;
  input: unknown;
  trigger: TaskTrigger;
  runtime?: TaskRuntimeRef;
  result?: unknown;
  /** Private runtime state used to resume an explicit execution. */
  checkpoint?: TaskExecutionCheckpoint;
};

export type TaskRunListItem = TaskSnapshot & {
  trigger: TaskTrigger;
  runtime?: TaskRuntimeRef;
};

/** Context is optional host-defined interaction context, never an authority credential. */
export type ModelCommandRequest = { text: string; language?: string; context?: unknown };
export type ResourceAdmission = {
  readonly attempt: number;
  readonly maxAttempts?: number;
};

export type ResourceActivity<TAdmission extends ResourceAdmission = ResourceAdmission> = {
  readonly attemptId: string;
  readonly correlationId: string;
  readonly causationId?: string;
  readonly operationAttempt?: {
    readonly attemptId: string;
    readonly ordinal: number;
  };
  readonly owner?: {
    readonly kind: 'operation' | 'intent-resolution';
    readonly id: string;
    readonly runId?: string;
  };
  readonly origin?: {
    readonly channel: 'web' | 'cli' | 'agent' | 'api' | 'system';
    readonly surface?: string;
    readonly clientInstanceId?: string;
  };
  readonly admission?: TAdmission;
};

export type ModelResourceActivity = ResourceActivity<
  ResourceAdmission & { readonly maxOutputTokens?: number }
>;

/** Runtime-owned causal attribution for one non-model service attempt. */
export type ServiceResourceActivity = ResourceActivity;

/** Locally observed evidence for one attempt against an external or scarce service. */
export type ServiceResourceAttemptEvidence = {
  readonly kind: 'service';
  readonly resourceId: string;
  readonly provider?: string;
  readonly action?: string;
  readonly outcome: 'started' | 'completed' | 'failed';
  readonly durationMs?: number;
  readonly activity?: ServiceResourceActivity;
};
/** Provider-reported metering for one model invocation. Monetary cost is deliberately excluded. */
export type ModelResourceUsage = {
  readonly provider: string;
  readonly model: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
  readonly cachedInputTokens?: number;
  readonly cacheWriteInputTokens?: number;
  readonly reasoningTokens?: number;
  readonly durationMs?: number;
  /** Runtime-owned causal attribution for this provider attempt. */
  readonly activity?: ModelResourceActivity;
};

/** Host-owned projection policy for resource evidence returned across a protocol boundary. */
export type ResourceEvidenceDisclosure = 'none' | 'summary' | 'debug';

export type ModelResourceEvidenceSummary = {
  readonly kind: 'model';
  readonly resourceId: 'model';
  /** Provider attempts admitted by the runtime, including attempts without usage reports. */
  readonly attempts: number;
  /** Admitted attempts for which the provider returned metering evidence. */
  readonly reportedAttempts?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  /** Admitted attempts whose provider call rejected. */
  readonly failedAttempts?: number;
  readonly totalTokens?: number;
  readonly durationMs?: number;
};

export type ServiceResourceEvidenceSummary = {
  readonly kind: 'service';
  readonly resourceId: string;
  readonly attempts: number;
  readonly failedAttempts?: number;
  readonly durationMs?: number;
};

export type ModelResourceAttemptEvidence = {
  readonly kind: 'model';
  readonly resourceId: 'model';
  readonly outcome: 'started' | 'completed' | 'failed';
  readonly activity?: ModelResourceActivity;
  readonly usage?: Omit<ModelResourceUsage, 'activity'>;
  readonly usageReported: boolean;
};

export type ResourceAttemptEvidence = ModelResourceAttemptEvidence | ServiceResourceAttemptEvidence;

export type ResourceEvidenceSummary = ModelResourceEvidenceSummary | ServiceResourceEvidenceSummary;

export type NonEmptyResourceEvidenceList<TValue> = readonly [TValue, ...TValue[]];

/** Portable resource evidence. Debug evidence may expose sensitive runtime topology and identity. */
export type ResourceEvidence =
  | {
      readonly visibility: 'summary';
      readonly resources: NonEmptyResourceEvidenceList<ResourceEvidenceSummary>;
    }
  | {
      readonly visibility: 'debug';
      readonly attempts: NonEmptyResourceEvidenceList<ResourceAttemptEvidence>;
    };

/** Released model-command v1 wire projection. Keep strict decoders backward compatible. */
export type ModelCommandResourceEvidence =
  | {
      readonly visibility: 'summary';
      readonly model: Omit<ModelResourceEvidenceSummary, 'kind' | 'resourceId'>;
    }
  | {
      readonly visibility: 'debug';
      readonly model: {
        readonly attempts: readonly ModelResourceUsage[];
        readonly attemptOutcomes?: readonly {
          readonly outcome: ModelResourceAttemptEvidence['outcome'];
          readonly activity?: ModelResourceActivity;
          readonly usageReported: boolean;
        }[];
      };
    };
export type ModelCommandResult<TRequest = unknown, TResponse = unknown> = (
  | {
      status: 'pending';
      message: string;
      run: TaskRunIdentity;
      interaction: TaskPendingInteraction;
    }
  | {
      status: 'started';
      message: string;
      request: TRequest;
      run: TaskRunIdentity;
    }
  | {
      status: 'executed';
      message: string;
      /** Canonical graph read, graph command, or operation invocation selected by the runtime. */
      request: TRequest;
      /** Canonical protocol response when the selected request produces data. */
      response?: TResponse;
      /** Output explicitly presented by the host after an operation succeeds. */
      operationOutput?: JsonValue;
    }
  | { status: 'answered' | 'unresolved'; message: string }
) & { readonly resourceUsage?: readonly ModelResourceUsage[] };
