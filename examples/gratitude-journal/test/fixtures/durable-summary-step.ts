import { Effect } from 'effect';

import {
  currentOperationExecutionContext,
  withOperationExecutionContext,
} from '../../../../packages/core/src/runtime/operation-execution-context.js';
import { executeTaskCheckpointStep } from '../../../../packages/core/src/runtime/server/tasks/execute-checkpoint-step.js';
import type {
  TaskDefinition,
  TaskExecutionCheckpoint,
} from '../../../../packages/core/src/runtime/server/tasks/types.js';

const summary: TaskDefinition<undefined, number> = {
  id: 'Journal.summarize',
  run: () => Effect.dieMessage('Expected checkpoint execution'),
  execution: {
    initial: () => ({ step: 'summarize' }),
    steps: {
      summarize: {
        run: ({ state, context }) =>
          Effect.gen(function* () {
            yield* Effect.yieldNow();
            const execution = yield* currentOperationExecutionContext;
            if (execution?.scope !== context.runId)
              return yield* Effect.dieMessage('Task resumed without its execution context.');
            return {
              kind: 'complete',
              result: (state as { step: string; processed: number }).processed,
            };
          }),
      },
    },
  },
};

export const summarizeCheckpoint = async (checkpoint: TaskExecutionCheckpoint, runId: string) => {
  const { transition } = await Effect.runPromise(
    withOperationExecutionContext(
      executeTaskCheckpointStep({
        task: summary,
        input: undefined,
        checkpoint,
        context: {
          taskId: summary.id,
          runId,
          trigger: { cause: 'system', actor: { kind: 'system' } },
          sleep: Effect.sleep,
          progress: () => Effect.dieMessage('Summary fixture does not emit intermediate progress.'),
        },
      }),
      { scope: runId, telemetrySpanName: summary.id, resources: new Map() },
    ),
  );
  if (transition.kind !== 'complete') throw new Error('Expected a completed summary step.');
  return transition.result;
};
