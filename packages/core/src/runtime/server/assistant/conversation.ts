import { type Cause, Effect, Exit } from 'effect';

import type { JsonValue } from '../../../value/json.js';
import type { ModelResourceUsage } from '../../contracts.js';
import { projectResourceEvidence } from '../resource-evidence.js';
import type { TaskExecutionStepContext, TaskFailure, TaskRunIdentity } from '../tasks/types.js';

import type { AssistantReply, AssistantTurnOutcome } from './turn.js';

export type AssistantConversationProgress = {
  phase: string;
  messages: readonly JsonValue[];
  usage?: readonly ModelResourceUsage[];
};

type ConversationQuestion = { id: string; text: string; replyTo?: string };
type ReportProgress = (progress: AssistantConversationProgress) => Promise<void>;

export type AssistantConversation<TInput> = {
  send(
    input: TInput,
    run: TaskRunIdentity,
    reportProgress: ReportProgress,
    signal: AbortSignal,
  ): Promise<ConversationQuestion | null>;
  resume(
    run: TaskRunIdentity,
    reply: AssistantReply,
    reportProgress: ReportProgress,
    signal: AbortSignal,
  ): Promise<ConversationQuestion | null>;
};

const runRef = ({ taskId, runId }: TaskExecutionStepContext): TaskRunIdentity => ({
  taskId,
  runId,
});

class ProgressFailure extends Error {
  constructor(readonly effectCause: Cause.Cause<TaskFailure>) {
    super('Assistant progress report failed.');
  }
}

const reportProgress =
  (context: TaskExecutionStepContext, signal: AbortSignal): ReportProgress =>
  async ({ phase, messages, usage }) => {
    const evidence = projectResourceEvidence(usage ?? [], 'summary');
    const exit = await Effect.runPromiseExit(
      context.progress({
        phase,
        message: JSON.stringify(messages),
        ...(evidence?.visibility === 'summary' ? { resourceEvidence: evidence } : {}),
      }),
      { signal },
    );
    if (Exit.isFailure(exit)) throw new ProgressFailure(exit.cause);
  };

const outcome = (question: ConversationQuestion | null): AssistantTurnOutcome<boolean> =>
  question
    ? {
        kind: 'input',
        request: {
          kind: 'native',
          id: question.id,
          prompt: question.text,
          ...(question.replyTo !== undefined ? { replyTo: question.replyTo } : {}),
        },
      }
    : { kind: 'complete', result: true };

const runConversationStep = (run: (signal: AbortSignal) => Promise<ConversationQuestion | null>) =>
  Effect.tryPromise({ try: run, catch: error => error }).pipe(
    Effect.catchAll(error =>
      error instanceof ProgressFailure ? Effect.failCause(error.effectCause) : Effect.die(error),
    ),
    Effect.map(outcome),
  );

export const bindAssistantConversation = <TInput>(conversation: AssistantConversation<TInput>) => ({
  start: ({ input, context }: { input: TInput; context: TaskExecutionStepContext }) =>
    runConversationStep(signal =>
      conversation.send(input, runRef(context), reportProgress(context, signal), signal),
    ),
  resume: ({ reply, context }: { reply: AssistantReply; context: TaskExecutionStepContext }) =>
    runConversationStep(signal =>
      conversation.resume(runRef(context), reply, reportProgress(context, signal), signal),
    ),
});
