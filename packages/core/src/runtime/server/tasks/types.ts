import type { Effect, Stream } from 'effect';

import type { GraphSchemaLike } from '../../../data-graph/definitions.js';
import type { JsonValue } from '../../../value/json.js';
import type {
  TaskActor,
  TaskApprovalInteractionResponse,
  TaskApprovalProposal,
  TaskExecutionCheckpoint,
  TaskInteractionResponse,
  TaskInteractionResponseContext,
  TaskInputDescriptor,
  TaskInputValueFor,
  TaskRunListItem,
  TaskRunIdentity,
  TaskRunRef,
  TaskRunSource,
  TaskRuntimeRef,
  TaskSnapshot,
  TaskStatus,
  TaskSubject,
  TaskTrigger,
} from '../../contracts.js';
import type { OperationRuntimeContext } from '../context-types.js';
import type { AnyEventDeclaration, EventOccurrence, EventRuntime } from '../events/types.js';
import type { OperationFailure } from '../operation/types.js';

export type {
  TaskActor,
  TaskApprovalInteractionResponse,
  TaskApprovalProposal,
  TaskChoiceInteractionOption,
  TaskChoiceInteractionResponse,
  TaskInputInteractionResponse,
  TaskInputDescriptor,
  TaskInputValue,
  TaskInputValueFor,
  TaskInteractionResponse,
  TaskInteractionResponseContext,
  TaskExecutionCheckpoint,
  TaskEventResume,
  TaskExecutionMetadata,
  TaskPendingChoiceInteraction,
  TaskPendingInputInteraction,
  TaskPendingApprovalInteraction,
  TaskPendingInteraction,
  TaskPendingEventWait,
  TaskWaitingOn,
  TaskRunListItem,
  TaskRunIdentity,
  TaskRunRef,
  TaskRunSource,
  TaskRuntimeRef,
  TaskSnapshot,
  TaskStatus,
  TaskSubject,
  TaskTrigger,
} from '../../contracts.js';

export type TaskFailure = OperationFailure<string, Record<string, unknown>>;

export type TaskChoiceInteractionRequest<TValue> = {
  id?: string;
  prompt: string;
  options: ReadonlyArray<{
    id: string;
    label: string;
    value: TValue;
  }>;
};

export type TaskInputInteractionRequest<TInput extends TaskInputDescriptor = TaskInputDescriptor> =
  {
    id?: string;
    prompt: string;
    input: TInput;
  };

export type TaskApprovalInteractionRequest = {
  id?: string;
  prompt: string;
  proposal: TaskApprovalProposal;
};

export type TaskApprovalDecision = Omit<TaskApprovalInteractionResponse, 'interactionId'>;

export type TaskInteractionContext = {
  choice<TValue>(request: TaskChoiceInteractionRequest<TValue>): Effect.Effect<TValue, TaskFailure>;
  input<TInput extends TaskInputDescriptor>(
    request: TaskInputInteractionRequest<TInput>,
  ): Effect.Effect<TaskInputValueFor<TInput>, TaskFailure>;
  approval(
    request: TaskApprovalInteractionRequest,
  ): Effect.Effect<TaskApprovalDecision, TaskFailure>;
};

export type TaskExecutionState = { readonly step: string };

export type TaskExecutionInteractionRequest =
  | TaskChoiceInteractionRequest<JsonValue>
  | TaskInputInteractionRequest
  | TaskApprovalInteractionRequest;

export type TaskExecutionTransition<TState extends TaskExecutionState, TResult> =
  | { readonly kind: 'continue'; readonly state: TState }
  | {
      readonly kind: 'interaction';
      readonly state: TState;
      readonly interaction: TaskExecutionInteractionRequest;
    }
  | {
      readonly kind: 'event';
      readonly state: TState;
      readonly event: TaskEventWaitRequest;
    }
  | { readonly kind: 'timer'; readonly state: TState; readonly dueAt: string }
  | { readonly kind: 'complete'; readonly result: TResult };

export type TaskEventWaitRequest = {
  readonly id?: string;
  readonly declaration: AnyEventDeclaration;
  readonly correlation?: Readonly<Record<string, JsonValue>>;
  readonly timeoutMs?: number;
  readonly onTimeout?: 'continue';
};

export type TaskExecutionStepContext = Omit<TaskContext, 'interact' | 'step'>;

export type TaskExecutionStepDefinition<TInput, TState extends TaskExecutionState, TResult> = {
  run(args: {
    readonly input: TInput;
    readonly state: TState;
    readonly response?: TaskInteractionResponse;
    readonly event?: EventOccurrence;
    readonly context: TaskExecutionStepContext;
  }): Effect.Effect<TaskExecutionTransition<TState, TResult>, TaskFailure>;
};

export type TaskExecutionDefinition<TInput, TState extends TaskExecutionState, TResult> = {
  initial(input: TInput): TState;
  steps: Readonly<Record<string, TaskExecutionStepDefinition<TInput, TState, TResult>>>;
};

export type TaskSchema<TValue = unknown> = GraphSchemaLike<TValue>;

export type TaskRunCreateInput = TaskRunIdentity & {
  enqueueTrace?: TaskRunSource['enqueueTrace'];
  checkpoint?: TaskExecutionCheckpoint;
  input?: unknown;
  trigger?: TaskTrigger;
  subject?: TaskSubject;
  runtime?: TaskRuntimeRef;
};

export type TaskRunsBySubjectQuery = {
  readonly subject: TaskSubject;
  /** Required so subject discovery is always explicitly bounded. Maximum: 100. */
  readonly limit: number;
  readonly statuses?: readonly TaskStatus[];
};

export type TaskStartAdmission = {
  key: string;
  policy: 'reuse-running' | 'skip-if-completed';
};

export type TaskStorageControl = {
  beginExecution?(ref: TaskRunIdentity): Effect.Effect<number, TaskFailure>;
  /** Observe persisted snapshots written by any process. */
  observeSnapshots?(ref: TaskRunIdentity): Stream.Stream<TaskSnapshot, TaskFailure>;
  /** Atomically selects an existing run or creates the proposed run. */
  admit?(
    input: TaskRunCreateInput,
    admission: TaskStartAdmission,
  ): Effect.Effect<{ source: TaskRunSource; created: boolean }, TaskFailure>;
  create(input: TaskRunCreateInput): Effect.Effect<TaskRunSource, TaskFailure>;
  getSnapshot(ref: TaskRunIdentity): Effect.Effect<TaskSnapshot, TaskFailure>;
  listRecent(limit?: number): Effect.Effect<TaskRunListItem[], TaskFailure>;
  listRecentForActor(
    actor: TaskActor,
    limit?: number,
  ): Effect.Effect<TaskRunListItem[], TaskFailure>;
  listBySubject(query: TaskRunsBySubjectQuery): Effect.Effect<TaskRunListItem[], TaskFailure>;
};

export type TaskStorageEngine = {
  /** Apply the patch atomically if the lifecycle state and any supplied runtime reference match, optionally checking execution lease availability. */
  updateIfStatus?(
    ref: TaskRunIdentity,
    status: TaskStatus,
    patch: Partial<TaskRunSource>,
    expected?: { runtime: TaskRuntimeRef | undefined; leaseState?: 'live' | 'available' },
  ): Effect.Effect<TaskSnapshot | undefined, TaskFailure>;
  loadSource(ref: TaskRunIdentity): Effect.Effect<TaskRunSource, TaskFailure>;
  attachRuntimeRef(
    ref: TaskRunIdentity,
    runtime: TaskRuntimeRef,
  ): Effect.Effect<TaskSnapshot, TaskFailure>;
  update(
    ref: TaskRunIdentity,
    patch: Partial<TaskRunSource>,
  ): Effect.Effect<TaskSnapshot, TaskFailure>;
  /** Atomically replaces the pending Interaction with its response and returns the run to running. */
  claimInteraction(
    ref: TaskRunIdentity,
    interactionId: string,
    checkpoint: TaskExecutionCheckpoint,
  ): Effect.Effect<TaskSnapshot | undefined, TaskFailure>;
  /** Atomically consumes a pending Event wait and returns the run to running. */
  claimEvent(
    ref: TaskRunIdentity,
    waitId: string,
    checkpoint: TaskExecutionCheckpoint,
  ): Effect.Effect<TaskSnapshot | undefined, TaskFailure>;
  readTimerClock?(): Effect.Effect<number, TaskFailure>;
  /** Lists recoverable provider submissions for the registered Tasks. */
  listRunnableSubmissions?(
    runtimeName: string,
    taskIds: readonly string[],
    limit: number,
  ): Effect.Effect<TaskRunIdentity[], TaskFailure>;
  /** Lists due timer waits and recoverable timer continuations for the registered Tasks. */
  listRunnableTimers?(
    runtimeName: string,
    taskIds: readonly string[],
  ): Effect.Effect<(TaskRunIdentity & { timerId?: string })[], TaskFailure>;
  /** Lists Event waits polled by a worker and Event continuations eligible for recovery. */
  listRunnableEventWaits?(
    runtimeName: string,
    taskIds: readonly string[],
  ): Effect.Effect<TaskRunIdentity[], TaskFailure>;
  /** Atomically consumes the exact pending timer and returns the run to running. */
  claimTimer?(
    ref: TaskRunIdentity,
    timerId: string,
    checkpoint: TaskExecutionCheckpoint,
  ): Effect.Effect<TaskSnapshot | undefined, TaskFailure>;
  cancelEvent(
    ref: TaskRunIdentity,
    waitId: string,
    status: 'cancelled' | 'failed',
    error?: NonNullable<TaskSnapshot['error']>,
  ): Effect.Effect<TaskSnapshot | undefined, TaskFailure>;
};

export type TaskStorage = TaskStorageControl &
  TaskStorageEngine & {
    get(ref: TaskRunIdentity): Effect.Effect<TaskSnapshot, TaskFailure>;
  };

export type TaskContext = TaskRunIdentity &
  Pick<TaskRunRef, 'subject'> & {
    trigger: TaskTrigger;
    createdAt?: string;
    interact: TaskInteractionContext;
    progress(
      progress: NonNullable<TaskSnapshot['progress']>,
    ): Effect.Effect<TaskSnapshot, TaskFailure>;
    sleep(milliseconds: number): Effect.Effect<void, TaskFailure>;
    step<TStep extends TaskStepDefinition<any, any>>(
      step: TStep,
      input: TaskStepInput<TStep>,
    ): Effect.Effect<TaskStepResult<TStep>, TaskFailure>;
    step<TInput, TResult>(name: string, input: TInput): Effect.Effect<TResult, TaskFailure>;
  };

export type TaskStepDefinition<TInput, TResult> = {
  id: string;
  input?: TaskSchema<TInput>;
  output?: TaskSchema<TResult>;
  run(input: TInput, context: TaskContext): Effect.Effect<TResult, TaskFailure>;
};

export type TaskStepInput<TStep> =
  TStep extends TaskStepDefinition<infer TInput, any> ? TInput : never;

export type TaskStepResult<TStep> =
  TStep extends TaskStepDefinition<any, infer TResult> ? TResult : never;

export type TaskStepRegistry = Record<string, TaskStepDefinition<any, any>>;

export type TaskStepDeclarations = TaskStepRegistry | ReadonlyArray<TaskStepDefinition<any, any>>;

export type TaskDefinition<TInput, TResult> = {
  id: string;
  input?: TaskSchema<TInput>;
  progress?: TaskSchema<NonNullable<TaskSnapshot['progress']>>;
  output?: TaskSchema<TResult>;
  steps?: TaskStepRegistry;
  execution?: TaskExecutionDefinition<TInput, TaskExecutionState, TResult>;
  run(input: TInput, context: TaskContext): Effect.Effect<TResult, TaskFailure>;
};

export type TaskDefinitionDeclaration<TInput, TResult> = Omit<
  TaskDefinition<TInput, TResult>,
  'steps'
> & {
  steps?: TaskStepDeclarations;
};

export type TaskDeclarations = Record<string, TaskDefinition<any, any>>;

export type TaskStartOptions = {
  admission?: TaskStartAdmission;
  runId?: string;
  trigger?: TaskTrigger;
  subject?: TaskSubject;
};

export type TaskMethod<TTask> =
  TTask extends TaskDefinition<infer TInput, any>
    ? (input: TInput, options?: TaskStartOptions) => Effect.Effect<TaskRunRef, TaskFailure>
    : never;

export type TaskMethods<TTasks extends TaskDeclarations> = {
  [TName in keyof TTasks]: TaskMethod<TTasks[TName]>;
};

export type TaskRuntime = {
  supportsAtomicAdmission?: boolean;
  register?<TInput, TResult>(task: TaskDefinition<TInput, TResult>): void;
  start<TInput, TResult>(
    task: TaskDefinition<TInput, TResult>,
    input: TInput,
    options?: TaskStartOptions,
  ): Effect.Effect<TaskRunRef, TaskFailure>;
  getSnapshot(ref: TaskRunIdentity): Effect.Effect<TaskSnapshot, TaskFailure>;
  listRecent(limit?: number): Effect.Effect<TaskRunListItem[], TaskFailure>;
  cancel?(ref: TaskRunIdentity): Effect.Effect<TaskSnapshot | undefined, TaskFailure>;
  cancelEventWait?(ref: TaskRunIdentity): Effect.Effect<TaskSnapshot, TaskFailure>;
  respondToInteraction?(
    ref: TaskRunIdentity,
    response: TaskInteractionResponse,
    context: TaskInteractionResponseContext,
  ): Effect.Effect<TaskSnapshot, TaskFailure>;
  observe?(ref: TaskRunIdentity): Stream.Stream<TaskSnapshot, TaskFailure>;
};

export type TaskExecutor = {
  createRuntime(storage: TaskStorage, options?: TaskRuntimeHostOptions): TaskRuntime;
};

export type TaskRuntimeHostOptions = {
  createExecutionContext?: (source: TaskRunSource) => OperationRuntimeContext | undefined;
  events?: {
    readonly runtime: EventRuntime;
    readonly declarations: readonly AnyEventDeclaration[];
  };
};

export type TaskConfig = {
  executor?: TaskExecutor;
  storage?: TaskStorage;
  runtime?: TaskRuntime;
  host?: TaskRuntimeHostOptions;
};

export type InProcessTaskExecutorOptions = {
  /** Persist explicit Tasks for an external worker. */
  deferExplicitExecution?: boolean;
  sleep?: (milliseconds: number) => Promise<void>;
  createRunId?: () => string;
  onBackgroundError?: (error: unknown) => void;
};

export type InProcessTasksOptions = InProcessTaskExecutorOptions &
  TaskRuntimeHostOptions & {
    storage?: TaskStorage;
  };

export type InProcessTaskRuntimeOptions = InProcessTaskExecutorOptions &
  TaskRuntimeHostOptions & {
    storage: TaskStorage;
    /** Run a non-checkpointed Task with host-owned persistence. */
    implicitExecution?: {
      runtimeName: string;
      run(
        ref: TaskRunIdentity,
        execute: (writes: Pick<TaskStorage, 'update'>) => Effect.Effect<void, TaskFailure>,
      ): Effect.Effect<void, TaskFailure>;
    };
    /** The external worker can atomically claim a persisted timer and resume its checkpoint. */
    supportsDurableTimers?: boolean;
    readTimerClock?: () => Promise<number>;
    withEventWaitTransaction?: <T>(ref: TaskRunIdentity, work: () => Promise<T>) => Promise<T>;
  };
