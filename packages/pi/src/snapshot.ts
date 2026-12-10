import type { Message, ToolResultMessage } from '@earendil-works/pi-ai';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import type { ModelResourceUsage } from '@ontahi/core/runtime/contracts';
import type { AssistantInputDefinition, AssistantTurnEngine } from '@ontahi/core/runtime/server';

type Snapshot = Awaited<ReturnType<AssistantTurnEngine['snapshot']>>;
type Question = NonNullable<Snapshot['question']>;

export function turnEntries(entries: readonly SessionEntry[]) {
  const messages = entries.filter(entry => entry.type === 'message');
  const start = messages.findLastIndex(entry => entry.message.role === 'user');
  return start < 0 ? [] : messages.slice(start);
}

function textOf(message: Message): string {
  if (typeof message.content === 'string') return message.content;
  return message.content
    .filter(part => part.type === 'text')
    .map(part => part.text)
    .join('');
}

export function questionResult(name: string, id: string, value: string): ToolResultMessage {
  return {
    role: 'toolResult',
    toolCallId: id,
    toolName: name,
    content: [{ type: 'text', text: value }],
    isError: false,
    timestamp: Date.now(),
  };
}

export function piSnapshot(
  entries: readonly SessionEntry[],
  definition: AssistantInputDefinition | false,
  running: boolean,
  activeQuestion: Question | undefined,
  error: string,
): Snapshot {
  const turn = turnEntries(entries);
  const initial = turn[0];
  const turnId = initial?.id;
  const messages: Snapshot['messages'][number][] = [];
  const usage: ModelResourceUsage[] = [];
  const questions = new Map<string, Question>();
  if (turnId && initial.message.role === 'user') {
    messages.push({ id: turnId, turnId, role: 'user', text: textOf(initial.message) });
  }

  for (const { message } of turn.slice(1)) {
    if (!turnId) break;
    if (message.role === 'assistant') {
      if (message.usage)
        usage.push({
          provider: message.provider,
          model: message.model,
          inputTokens: message.usage.input + message.usage.cacheRead + message.usage.cacheWrite,
          cachedInputTokens: message.usage.cacheRead,
          outputTokens: message.usage.output,
          totalTokens: message.usage.totalTokens,
        });
      for (const part of message.content) {
        if (part.type !== 'toolCall' || !definition || part.name !== definition.tool.name) continue;
        try {
          const { prompt } = definition.toInteraction({
            kind: 'tool',
            id: part.id,
            name: part.name,
            arguments: part.arguments,
          });
          questions.set(part.id, { id: part.id, callId: part.id, text: prompt });
        } catch {
          // Invalid tool calls do not produce a recoverable interaction.
        }
      }
    }
    if (message.role === 'toolResult' && !message.isError) {
      const question = questions.get(message.toolCallId);
      if (question)
        messages.push(
          { ...question, role: 'assistant', turnId },
          {
            id: question.id + ':reply',
            callId: question.id,
            turnId,
            role: 'user',
            text: textOf(message),
          },
        );
    }
  }

  const last = turn.at(-1)?.message;
  const pending =
    last?.role === 'assistant' ? last.content.filter(part => part.type === 'toolCall') : [];
  const recovered =
    !running && last?.role === 'assistant' && last.stopReason === 'toolUse' && pending.length === 1
      ? questions.get(pending[0].id)
      : undefined;
  const question = activeQuestion ?? recovered ?? null;
  const final = last?.role === 'assistant' && last.stopReason === 'stop' && !pending.length;
  if (turnId && final && textOf(last)) {
    messages.push({ id: turnId + ':assistant', turnId, role: 'assistant', text: textOf(last) });
  }
  const failure =
    error ||
    (last?.role === 'assistant' && last.stopReason === 'error' ? last.errorMessage : '') ||
    '';
  return {
    ...(turnId ? { turnId } : {}),
    messages,
    question,
    usage,
    busy: running && !question,
    error: failure,
    finished: !running && Boolean(final || failure),
    ...(question ? { pendingQuestionId: question.id } : {}),
  };
}
