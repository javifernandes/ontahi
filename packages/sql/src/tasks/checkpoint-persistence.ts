import type { TaskFailure, TaskRunIdentity, TaskRunSource } from '@ontahi/core/runtime/server';
import type { TaskExecutionCheckpoint } from '@ontahi/core/runtime/server/tasks';
import type { Effect } from 'effect';

/** An execution fence tied to the worker instance that acquired it. */
export type CheckpointLease = { readonly id: string; readonly epoch: number };

export type CheckpointChanges = Partial<
  Pick<
    TaskRunSource,
    'status' | 'result' | 'progress' | 'startedAt' | 'completedAt' | 'error' | 'executionMetadata'
  >
> & {
  /** Omit to preserve the checkpoint. Send null to clear it, including over JSON. */
  checkpoint?: TaskExecutionCheckpoint | null;
};

/** Experimental boundary between the checkpoint driver and transactional persistence. */
export type CheckpointPersistence = {
  // A claim can settle a pending Event. In that case the checkpoint and delivery commit together.
  claim(ref: TaskRunIdentity): Effect.Effect<{ lease?: CheckpointLease } | undefined, TaskFailure>;
  /** Load the current source only while this worker still owns the lease. */
  load(ref: TaskRunIdentity, lease: CheckpointLease): Effect.Effect<TaskRunSource, TaskFailure>;
  renew(ref: TaskRunIdentity, lease: CheckpointLease): Effect.Effect<void, TaskFailure>;
  write(
    ref: TaskRunIdentity,
    lease: CheckpointLease,
    changes: CheckpointChanges,
  ): Effect.Effect<TaskRunSource, TaskFailure>;
};
