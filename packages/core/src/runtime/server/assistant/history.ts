import { Effect } from 'effect';

import { createEntityRef, query } from '../../../data-graph/index.js';
import type { DataGraphExecutionRuntime } from '../../data/runtime.js';

import { assistantEntities } from './entities.js';

const { Conversation, Message } = assistantEntities;

export type AssistantHistoryMessage = {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly runId?: string;
};

type AssistantHistorySnapshot = {
  readonly conversationId: string;
  readonly activeRunId: string | null;
  readonly messages: readonly AssistantHistoryMessage[];
};

/** Apply visible engine messages inside the host's Data Graph transaction. */
export const writeAssistantHistory = <TReadError, TWriteError>(
  transaction: Pick<
    DataGraphExecutionRuntime<TReadError, unknown, unknown, TWriteError>,
    'get' | 'runCommand'
  >,
  { conversationId, activeRunId, messages }: AssistantHistorySnapshot,
) =>
  Effect.gen(function* () {
    const stored = yield* transaction.get(
      query(Conversation)
        .where(row => row.id.eq(conversationId))
        .include(row => ({ messages: row.messages.orderBy(message => message.position) })),
      undefined,
    );
    if (stored?.activeRunId !== activeRunId) {
      yield* transaction.runCommand({
        kind: 'command',
        operation: 'upsert',
        root: Conversation,
        selection: { kind: 'none' },
        payload: { id: conversationId, activeRunId },
        upsert: { conflictOn: ['id'], strategy: 'merge' },
      });
    }

    const conversation = createEntityRef(Conversation, { id: conversationId });
    const byId = new Map(stored?.messages.map(message => [message.id, message]));
    let position = (stored?.messages.at(-1)?.position ?? -1) + 1;
    const changes = [...new Map(messages.map(message => [message.id, message])).values()].flatMap(
      message => {
        const previous = byId.get(message.id);
        const runId = message.runId ?? previous?.runId ?? null;
        if (
          previous?.role === message.role &&
          previous.text === message.text &&
          previous.runId === runId
        ) {
          return [];
        }
        return [{ ...message, runId, conversation, position: previous?.position ?? position++ }];
      },
    );
    if (changes.length) {
      yield* transaction.runCommand({
        kind: 'command',
        operation: 'upsert',
        root: Message,
        selection: { kind: 'none' },
        payload: changes,
        upsert: { conflictOn: ['id'], strategy: 'merge' },
      });
    }
  });
