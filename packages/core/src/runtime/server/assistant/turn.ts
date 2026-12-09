import { Effect } from 'effect';

import { defineTaskExecution, defineTaskExecutionStep } from '../tasks/definitions.js';
import {
  invalidTaskInteractionFailure,
  invalidTaskInteractionResponseFailure,
  taskInteractionMismatchFailure,
} from '../tasks/failures.js';
import type {
  TaskExecutionDefinition,
  TaskExecutionStepContext,
  TaskExecutionTransition,
  TaskFailure,
} from '../tasks/types.js';

import { bindAssistantConversation, type AssistantConversation } from './conversation.js';
import {
  defineAssistantNativeInput,
  defineAssistantQuestion,
  type AssistantInputBinding,
  type AssistantInputRequest,
  type AssistantInputTool,
} from './input.js';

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
  input?: AssistantInputBinding | false;
  start: (args: {
    input: TInput;
    context: TaskExecutionStepContext;
    questionTool?: AssistantInputTool;
  }) => Effect.Effect<AssistantTurnOutcome<TResult>, TaskFailure>;
  /** Reattach to the original request using replyTo. The durable runtime owns the public claim. */
  resume: (args: {
    input: TInput;
    reply: AssistantReply;
    context: TaskExecutionStepContext;
    questionTool?: AssistantInputTool;
  }) => Effect.Effect<AssistantTurnOutcome<TResult>, TaskFailure>;
};

const createAssistantTurn = <TInput, TResult>(options: AssistantTurnOptions<TInput, TResult>) => {
  const binding = options.input ?? defineAssistantQuestion();
  const questionTool = binding ? binding.tool : undefined;
  const transition = (
    outcome: AssistantTurnOutcome<TResult>,
    context: TaskExecutionStepContext,
  ): Effect.Effect<TaskExecutionTransition<AssistantTurnState, TResult>, TaskFailure> => {
    if (outcome.kind === 'complete') return Effect.succeed(outcome);
    if (!binding) {
      return Effect.fail(
        invalidTaskInteractionFailure(context, 'Assistant questions are disabled.'),
      );
    }
    const { request } = outcome;
    return Effect.try({
      try: () => {
        return {
          kind: 'interaction',
          state: {
            step: 'respond',
            interactionId: request.id,
            replyTo: request.replyTo ?? request.id,
          },
          interaction: binding.toInteraction(request),
        };
      },
      catch: () => invalidTaskInteractionFailure(context, 'Invalid Assistant input request.'),
    });
  };

  return defineTaskExecution<TInput, AssistantTurnState, TResult>({
    initial: () => ({ step: 'start' }),
    steps: {
      start: defineTaskExecutionStep({
        run: ({ input, context }) =>
          options
            .start({ input, context, ...(questionTool && { questionTool }) })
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
            !binding ||
            !binding.acceptsReply(response.value)
          ) {
            return Effect.fail(invalidTaskInteractionResponseFailure(context, state.interactionId));
          }
          const reply = {
            interactionId: state.interactionId,
            replyTo: state.replyTo,
            value: response.value,
          };
          return options
            .resume({ input, reply, context, ...(questionTool && { questionTool }) })
            .pipe(Effect.flatMap(outcome => transition(outcome, context)));
        },
      }),
    },
  });
};

type AssistantConversationOptions<TInput> = {
  conversation: AssistantConversation<TInput>;
  input?: AssistantInputBinding | false;
};

export function defineAssistantTurn<TInput, TResult>(
  options: AssistantTurnOptions<TInput, TResult>,
): TaskExecutionDefinition<TInput, AssistantTurnState, TResult>;
export function defineAssistantTurn<TInput>(
  options: AssistantConversationOptions<TInput>,
): TaskExecutionDefinition<TInput, AssistantTurnState, boolean>;
export function defineAssistantTurn<TInput, TResult>(
  options: AssistantConversationOptions<TInput> | AssistantTurnOptions<TInput, TResult>,
) {
  if ('conversation' in options) {
    return createAssistantTurn({
      ...bindAssistantConversation(options.conversation),
      input: options.input ?? defineAssistantNativeInput(),
    });
  }
  return createAssistantTurn(options);
}
