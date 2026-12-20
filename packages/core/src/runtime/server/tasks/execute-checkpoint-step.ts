import { Effect } from 'effect';

import { hasOwn } from '../../../value/object.js';

import { isTaskExecutionState } from './execution-interactions.js';
import { invalidTaskDefinitionFailure, missingTaskStepFailure } from './failures.js';
import type { TaskDefinition, TaskExecutionCheckpoint, TaskExecutionStepContext } from './types.js';
import { validateTaskOutput } from './validation.js';

export const taskTimerDueAtMs = (dueAt: string): number | undefined => {
  const date = new Date(dueAt);
  const milliseconds = date.getTime();
  return Number.isFinite(milliseconds) && date.toISOString() === dueAt ? milliseconds : undefined;
};

/** Runs one persisted step. The host owns claims, transition persistence and external effects. */
export const executeTaskCheckpointStep = <TInput, TResult>({
  task,
  input,
  checkpoint,
  context,
}: {
  task: TaskDefinition<TInput, TResult>;
  input: TInput;
  checkpoint: TaskExecutionCheckpoint;
  context: TaskExecutionStepContext;
}) =>
  Effect.gen(function* () {
    if (!task.execution || checkpoint.version !== 1 || !isTaskExecutionState(checkpoint.state)) {
      return yield* Effect.fail(
        invalidTaskDefinitionFailure(task.id, 'Persisted explicit execution state is invalid.', {}),
      );
    }

    const stepId = checkpoint.state.step;
    const step = hasOwn(task.execution.steps, stepId) ? task.execution.steps[stepId] : undefined;
    if (!step) return yield* Effect.fail(missingTaskStepFailure(task.id, checkpoint.state.step));

    const transition = yield* step.run({
      input,
      state: checkpoint.state,
      ...(checkpoint.response ? { response: checkpoint.response } : {}),
      ...(checkpoint.eventOccurrence ? { event: checkpoint.eventOccurrence } : {}),
      context,
    });

    if (transition.kind === 'complete') {
      const result = yield* validateTaskOutput(task, transition.result);
      return { stepId, transition: { ...transition, result } };
    }
    if (!isTaskExecutionState(transition.state)) {
      return yield* Effect.fail(
        invalidTaskDefinitionFailure(
          task.id,
          'Explicit execution step returned an invalid JSON-safe state.',
          { stepId: checkpoint.state.step },
        ),
      );
    }
    return { stepId, transition };
  });
