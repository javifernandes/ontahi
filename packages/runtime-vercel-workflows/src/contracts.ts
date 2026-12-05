import type {
  AnyEventDeclaration,
  EventRuntime,
  OperationRuntimeContext,
} from '@ontahi/core/runtime/server';
import type {
  TaskDefinition,
  TaskRunSource,
  TaskSnapshot,
  TaskStorage,
} from '@ontahi/core/runtime/server/tasks';

export type VercelTaskWorkflowInput = {
  taskId: string;
  runId: string;
};

export type VercelTaskWorkflow = (input: VercelTaskWorkflowInput) => Promise<unknown>;

export type VercelTaskStepWorkflowInput = VercelTaskWorkflowInput & {
  stepName: string;
  input: unknown;
};

export type VercelTaskStepWorkflow = (input: VercelTaskStepWorkflowInput) => Promise<unknown>;

export type VercelTaskStepRunner = (input: VercelTaskStepWorkflowInput) => Promise<unknown>;

export type VercelWorkflowTaskStorage = Pick<
  TaskStorage,
  | 'admit'
  | 'observeSnapshots'
  | 'updateIfStatus'
  | 'readTimerClock'
  | 'listRunnableSubmissions'
  | 'create'
  | 'attachRuntimeRef'
  | 'update'
  | 'loadSource'
  | 'getSnapshot'
  | 'claimInteraction'
  | 'claimEvent'
  | 'cancelEvent'
  | 'listRecent'
>;

export type VercelWorkflowTaskRuntimeOptions = {
  taskRunStore: VercelWorkflowTaskStorage;
  resolveWorkflow(taskId: string): VercelTaskWorkflow | undefined;
  createRunId?: () => string;
  /** Opt into a database-clock lease for Workflow submission and attachment. */
  submissionLeaseMs?: number;
  /** Journal provider requests and let a worker recover unlinked submissions. */
  submissionRecovery?: boolean;
};

export type VercelWorkflowTaskExecutorStore = Pick<
  TaskStorage,
  'loadSource' | 'update' | 'updateIfStatus' | 'claimEvent' | 'claimTimer' | 'cancelEvent'
>;

export type VercelWorkflowTaskEvents = {
  readonly runtime: EventRuntime;
  readonly declarations: readonly AnyEventDeclaration[];
};

export type VercelWorkflowTaskExecutorOptions = {
  taskRunStore: VercelWorkflowTaskExecutorStore;
  getTaskDefinition(taskId: string): TaskDefinition<any, any> | undefined;
  createExecutionContext?(source: TaskRunSource): OperationRuntimeContext | undefined;
  events?: VercelWorkflowTaskEvents;
  writeProgressEvent?(
    runId: string,
    progress: NonNullable<TaskSnapshot['progress']>,
  ): Promise<unknown>;
  writeResultEvent?(runId: string, result: unknown): Promise<unknown>;
};
