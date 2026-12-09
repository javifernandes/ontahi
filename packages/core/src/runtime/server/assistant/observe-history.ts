import { Effect } from 'effect';

import type { DataGraphExecutionRuntime } from '../../data/runtime.js';
import type { DataGraphTransactionCapability } from '../../transaction.js';

import { writeAssistantHistory, type AssistantHistoryMessage } from './history.js';

type ObservedMessage = AssistantHistoryMessage & { readonly turnId: string };
type EngineSnapshot = {
  readonly turnId?: string;
  readonly messages: readonly ObservedMessage[];
  readonly busy: boolean;
  readonly finished: boolean;
  readonly pendingQuestionId?: string;
};
type ObservedRun = {
  readonly runId: string;
  readonly previous?: string | null;
  readonly recovered?: boolean;
  readonly started: number;
};

export const observeAssistantHistory =
  <
    TMessage extends ObservedMessage,
    TSnapshot extends EngineSnapshot & { readonly messages: readonly TMessage[] },
    TTransaction extends Pick<
      DataGraphExecutionRuntime<unknown, unknown, unknown>,
      'get' | 'runCommand'
    >,
  >(
    engine: { snapshot(session: string): Promise<TSnapshot> },
    {
      conversationId,
      transaction,
      writeMessageMetadata,
    }: {
      conversationId: string;
      transaction: DataGraphTransactionCapability<TTransaction, unknown>['transaction'];
      writeMessageMetadata?: (
        transaction: TTransaction,
        messages: TSnapshot['messages'],
      ) => Effect.Effect<void, unknown>;
    },
  ) =>
  async (session: string, run?: ObservedRun) => {
    let snapshot: TSnapshot;
    try {
      snapshot = await engine.snapshot(session);
    } catch (error) {
      return { kind: 'unavailable' as const, error };
    }
    const isCurrentTurn = Boolean(snapshot.turnId && snapshot.turnId !== run?.previous);
    const settled = Boolean(
      run &&
      !snapshot.busy &&
      !snapshot.pendingQuestionId &&
      ((snapshot.finished && isCurrentTurn) ||
        run.recovered ||
        ((snapshot.turnId ?? null) === run.previous && Date.now() - run.started > 15_000)),
    );
    await Effect.runPromise(
      transaction(tx =>
        Effect.gen(function* () {
          yield* writeAssistantHistory(tx, {
            conversationId,
            activeRunId: settled ? null : (run?.runId ?? null),
            messages: snapshot.messages.map(({ id, role, text, turnId }) => ({
              id,
              role,
              text,
              ...(run && isCurrentTurn && turnId === snapshot.turnId ? { runId: run.runId } : {}),
            })),
          });
          if (writeMessageMetadata && snapshot.messages.length) {
            yield* writeMessageMetadata(tx, snapshot.messages);
          }
        }),
      ),
    );
    return { kind: 'observed' as const, snapshot, settled };
  };
