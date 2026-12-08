import { Effect } from 'effect';

import { defineTaskExecution, defineTaskExecutionStep } from '../tasks/definitions.js';
import {
  invalidTaskInteractionFailure,
  invalidTaskInteractionResponseFailure,
  taskInteractionMismatchFailure,
} from '../tasks/failures.js';
import type {
  TaskExecutionStepContext,
  TaskExecutionTransition,
  TaskFailure,
} from '../tasks/types.js';

import type { AssistantInputDefinition, AssistantInputRequest } from './input.js';

export type AssistantTurnOutcome<TResult> =
  | { readonly kind: 'input'; readonly request: AssistantInputRequest }
  | { readonly kind: 'complete'; readonly result: TResult };

export type AssistantReply = {
  readonly interactionId: string;
  readonly replyTo: string;
  readonly value: string;
};

type AssistantTurnState =
  | { readonly step: 'start' }
  | { readonly step: 'respond'; readonly interactionId: string; readonly replyTo: string };

type AssistantTurnOptions<TInput, TResult> = {
  input: AssistantInputDefinition;
  start: (args: {
    input: TInput;
    context: TaskExecutionStepContext;
  }) => Effect.Effect<AssistantTurnOutcome<TResult>, TaskFailure>;
  /** Reattach to the original request using replyTo. The durable runtime owns the public claim. */
  resume: (args: {
    input: TInput;
    reply: AssistantReply;
    context: TaskExecutionStepContext;
  }) => Effect.Effect<AssistantTurnOutcome<TResult>, TaskFailure>;
};

export const defineAssistantTurn = <TInput, TResult>(
  options: AssistantTurnOptions<TInput, TResult>,
) => {
  const transition = (outcome: AssistantTurnOutcome<TResult>, context: TaskExecutionStepContext) =>
    Effect.try({
      try: (): TaskExecutionTransition<AssistantTurnState, TResult> => {
        if (outcome.kind === 'complete') return outcome;
        const { request } = outcome;
        return {
          kind: 'interaction',
          state: {
            step: 'respond',
            interactionId: request.id,
            replyTo: request.replyTo ?? request.id,
          },
          interaction: options.input.toInteraction(request),
        };
      },
      catch: () => invalidTaskInteractionFailure(context, 'Invalid Assistant input request.'),
    });

  return defineTaskExecution<TInput, AssistantTurnState, TResult>({
    initial: () => ({ step: 'start' }),
    steps: {
      start: defineTaskExecutionStep({
        run: ({ input, context }) =>
          options
            .start({ input, context })
            .pipe(Effect.flatMap(outcome => transition(outcome, context))),
      }),
      respond: defineTaskExecutionStep({
        run: ({ input, state, response, context }) => {
          if (state.step !== 'respond') {
            return Effect.fail(
              invalidTaskInteractionFailure(context, 'Missing Assistant reply checkpoint.'),
            );
          }
          if (response && response.interactionId !== state.interactionId) {
            return Effect.fail(taskInteractionMismatchFailure(context, response.interactionId));
          }
          if (
            !response ||
            !('value' in response) ||
            typeof response.value !== 'string' ||
            !options.input.acceptsReply(response.value)
          ) {
            return Effect.fail(invalidTaskInteractionResponseFailure(context, state.interactionId));
          }
          const reply = {
            interactionId: state.interactionId,
            replyTo: state.replyTo,
            value: response.value,
          };
          return options
            .resume({ input, reply, context })
            .pipe(Effect.flatMap(outcome => transition(outcome, context)));
        },
      }),
    },
  });
};
