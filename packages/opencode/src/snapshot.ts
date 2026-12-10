import type { ModelResourceUsage } from '@ontahi/core/runtime/contracts';

import type { OpenCodeMessage, OpenCodePart, OpenCodeQuestion } from './protocol.js';

type VisibleMessage = {
  id: string;
  role: 'user' | 'assistant';
  turnId: string;
  text: string;
  callId?: string;
};

export const validCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

const tokenCounts = ({ input, output, total }: NonNullable<OpenCodePart['tokens']>) => ({
  ...(validCount(input) && { inputTokens: input }),
  ...(validCount(output) && { outputTokens: output }),
  ...(validCount(total) && { totalTokens: total }),
});

export function turnUsage(messages: OpenCodeMessage[], turnId?: string) {
  const steps = new Map<string, ModelResourceUsage>();
  for (const { info, parts } of messages) {
    if (
      info.role !== 'assistant' ||
      info.parentID !== turnId ||
      !info.providerID ||
      !info.modelID
    ) {
      continue;
    }
    for (const part of parts) {
      if (part.type !== 'step-finish' || !part.id || !part.tokens) continue;
      const usage = tokenCounts(part.tokens);
      if (Object.keys(usage).length) {
        steps.set(part.id, { provider: info.providerID, model: info.modelID, ...usage });
      }
    }
  }
  return [...steps.values()];
}

export function latestContext(messages: OpenCodeMessage[]) {
  for (const { info, parts } of [...messages].reverse()) {
    if (info.role !== 'assistant' || !info.providerID || !info.modelID) continue;
    const step = parts.findLast(part => part.type === 'step-finish' && part.tokens);
    if (!step?.tokens) continue;
    const { total } = step.tokens;
    if (validCount(total)) {
      return { provider: info.providerID, model: info.modelID, usedTokens: total };
    }
    return null;
  }
  return null;
}

export function conversationParts({ info, parts }: OpenCodeMessage): VisibleMessage[] {
  const turnId = info.parentID ?? info.id;
  return parts.flatMap(part => {
    if (part.type === 'text' && typeof part.text === 'string' && !part.synthetic && !part.ignored) {
      return [{ id: part.id, role: info.role, turnId, text: part.text }];
    }
    if (part.type !== 'tool' || part.tool !== 'question' || part.state?.status !== 'completed')
      return [];

    const questions = part.state.input?.questions;
    const answers = part.state.metadata?.answers;
    if (!Array.isArray(questions) || !Array.isArray(answers)) return [];
    return questions.flatMap(({ question }, index) => {
      const answer = answers[index];
      if (
        typeof question !== 'string' ||
        !Array.isArray(answer) ||
        !answer.length ||
        !answer.every(value => typeof value === 'string')
      )
        return [];
      const interaction = part.callID ? { callId: part.callID } : {};
      return [
        {
          id: `${part.id}:question:${index}`,
          role: 'assistant',
          turnId,
          text: question,
          ...interaction,
        },
        {
          id: `${part.id}:answer:${index}`,
          role: 'user',
          turnId,
          text: answer.join('\n'),
          ...interaction,
        },
      ];
    });
  });
}

export function openQuestion(pending: OpenCodeQuestion | undefined) {
  const [question] = pending?.questions ?? [];
  if (
    !pending ||
    !question ||
    pending.questions.length !== 1 ||
    question.options.length !== 0 ||
    question.custom === false
  ) {
    return null;
  }
  return {
    id: pending.id,
    text: question.question,
    ...(pending.tool?.callID ? { callId: pending.tool.callID } : {}),
  };
}
