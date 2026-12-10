import { Effect } from 'effect';

import type { ModelResourceUsage } from '../../contracts.js';
import type { TaskRunIdentity } from '../tasks/types.js';

import type { AssistantConversation } from './conversation.js';
import type { AssistantReply } from './turn.js';

export type AssistantMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  turnId: string;
  callId?: string;
};

export type AssistantQuestion = { id: string; text: string; callId?: string };
export type AssistantTurnSnapshot = {
  turnId?: string;
  messages: readonly AssistantMessage[];
  question: AssistantQuestion | null;
  usage?: readonly ModelResourceUsage[];
  error: string;
  /** True after the engine has settled this turn, even if the host retains its checkpoint. */
  settled?: boolean;
};

export type AssistantTurnProgress = {
  phase: 'question' | 'responding' | 'failed' | 'finished';
  messages: readonly AssistantMessage[];
  usage?: readonly ModelResourceUsage[];
};

export type AssistantTextPart = { text: string; streamed: boolean };
export type AssistantTurnUpdate = 'text' | 'snapshot';
type AssistantEngineSnapshot = AssistantTurnSnapshot & {
  busy: boolean;
  finished: boolean;
  pendingQuestionId?: string;
};

export type AssistantTurnEngine = {
  observeTurn(
    session: string,
    signal: AbortSignal,
    onUpdate: (update: AssistantTurnUpdate) => void,
  ): Promise<ReadonlyMap<string, AssistantTextPart>>;
  snapshot(session: string): Promise<AssistantEngineSnapshot>;
  send(session: string, text: string): Promise<unknown>;
  answer(session: string, questionId: string, text: string): Promise<void>;
};

type OpenQuestionResponse = { interactionId: string; value: string };
type TurnInput =
  | { text: string; response?: never }
  | { text?: never; response: OpenQuestionResponse }
  | { text?: never; response?: never };

type AssistantTurnOptions = {
  engine: AssistantTurnEngine;
  session: string;
  turn: { previous?: string | null; recovered?: boolean };
  input: TurnInput;
  inspect: () => Promise<AssistantTurnSnapshot>;
  isActive: () => boolean;
  assertNotReplaced: () => void;
  assertActive: () => void;
  onStartFailed: () => Promise<void>;
  reportProgress: (progress: AssistantTurnProgress) => Promise<void>;
  signal: AbortSignal;
};

function progressFor(
  state: AssistantTurnSnapshot,
  previous: string | null | undefined,
  parts: ReadonlyMap<string, AssistantTextPart>,
): AssistantTurnProgress {
  const current = state.messages.at(-1)?.turnId;
  const messages =
    current && current !== previous
      ? state.messages.filter(message => message.turnId === current)
      : [];
  const present = new Set(messages.map(message => message.id));
  const visible = messages.map(message => {
    const part = parts.get(message.id);
    return part?.streamed && message.role === 'assistant'
      ? { ...message, text: part.text }
      : message;
  });
  if (current && current !== previous) {
    for (const [id, part] of parts) {
      if (part.streamed && !present.has(id)) {
        visible.push({ id, role: 'assistant', text: part.text, turnId: current });
      }
    }
  }
  return {
    phase: state.question ? 'question' : 'responding',
    usage: state.turnId !== previous ? state.usage : undefined,
    messages: visible,
  };
}

async function observeUntilSettled(
  {
    inspect,
    isActive,
    assertNotReplaced,
    reportProgress,
    signal,
  }: Pick<
    AssistantTurnOptions,
    'inspect' | 'isActive' | 'assertNotReplaced' | 'reportProgress' | 'signal'
  >,
  turn: AssistantTurnOptions['turn'],
  parts: ReadonlyMap<string, AssistantTextPart>,
  updates: { refresh: boolean; changed: boolean },
): Promise<AssistantTurnSnapshot | null> {
  let state: AssistantTurnSnapshot | undefined;
  let nextRefresh = 0;
  let lastProgress: string | undefined;
  while (isActive() && !signal.aborted) {
    if (!state || updates.refresh || Date.now() >= nextRefresh) {
      updates.refresh = false;
      state = await inspect();
      assertNotReplaced();
      nextRefresh = Date.now() + 500;
      updates.changed = true;
    }
    if (state.settled || !isActive()) return state;
    if (updates.changed) {
      updates.changed = false;
      const progress = progressFor(state, turn.previous, parts);
      const serialized = JSON.stringify(progress);
      if (serialized !== lastProgress) {
        await reportProgress(progress);
        lastProgress = serialized;
      }
    }
    assertNotReplaced();
    if (state.question) return state;
    if (isActive()) await Effect.runPromise(Effect.sleep(80), { signal });
  }

  assertNotReplaced();
  // A host can release the checkpoint while another caller inspects the engine.
  // Read the final snapshot only if we can correlate it with a snapshot already seen.
  if (!state?.turnId || state.turnId === turn.previous) return null;
  const final = await inspect();
  assertNotReplaced();
  return final.turnId === state.turnId ? final : null;
}

// The conversation owns the durable run and its workspace artifacts. The engine owns the
// session, pending question and translation of provider events.
async function runAssistantTurn({
  engine,
  session,
  turn,
  input: { text, response },
  inspect,
  isActive,
  assertActive,
  assertNotReplaced,
  onStartFailed,
  reportProgress,
  signal,
}: AssistantTurnOptions): Promise<AssistantQuestion | null> {
  const controller = new AbortController();
  const streamSignal = AbortSignal.any([controller.signal, signal]);
  const updates = { refresh: true, changed: false };
  let sent = !text;
  try {
    let parts: ReadonlyMap<string, AssistantTextPart> = new Map();
    try {
      parts = await engine.observeTurn(session, streamSignal, kind => {
        if (kind === 'snapshot') updates.refresh = true;
        else updates.changed = true;
      });
    } catch {
      // Snapshots still track the turn if the event stream is unavailable.
    }
    assertActive();
    if (text) {
      await engine.send(session, text);
      sent = true;
    }
    if (response) {
      const { pendingQuestionId } = await engine.snapshot(session);
      assertActive();
      if (pendingQuestionId === response.interactionId) {
        turn.recovered = false;
        await engine.answer(session, response.interactionId, response.value);
      }
    }

    const complete = await observeUntilSettled(
      { inspect, isActive, assertNotReplaced, reportProgress, signal },
      turn,
      parts,
      updates,
    );
    assertNotReplaced();
    if (!complete) throw new Error('Assistant turn ended without a correlated snapshot.');
    if (complete.question) return complete.question;

    if (complete.turnId && complete.turnId !== turn.previous) {
      await reportProgress({
        phase: complete.error ? 'failed' : 'finished',
        messages: complete.messages.filter(message => message.turnId === complete.turnId),
        usage: complete.usage,
      });
    }
    if (complete.error) throw new Error(complete.error);
    return null;
  } catch (error) {
    if (isActive() && !sent) await onStartFailed();
    throw error;
  } finally {
    controller.abort();
  }
}

type EngineTurn = AssistantTurnOptions['turn'] & { run: TaskRunIdentity };
type EngineTurnOptions<TTurn extends EngineTurn> = {
  engine: AssistantTurnEngine;
  session: () => string | undefined;
  activeTurn: () => TTurn | undefined;
  start: (input: { text: string }, run: TaskRunIdentity) => Promise<TTurn>;
  inspect: () => Promise<AssistantTurnSnapshot>;
  onStartFailed: (turn: TTurn) => Promise<void>;
  missingTurnError: () => Error;
};

export const bindAssistantEngineTurn = <TTurn extends EngineTurn>({
  engine,
  session,
  activeTurn,
  start,
  inspect,
  onStartFailed,
  missingTurnError,
}: EngineTurnOptions<TTurn>): AssistantConversation<{ text: string }> => {
  const stream = (
    turn: TTurn,
    input: TurnInput,
    reportProgress: Parameters<AssistantConversation<{ text: string }>['send']>[2],
    signal: AbortSignal,
  ) => {
    const currentSession = session();
    if (!currentSession) throw missingTurnError();
    const assertNotReplaced = () => {
      signal.throwIfAborted();
      const active = activeTurn();
      if (active && active !== turn) throw missingTurnError();
    };
    return runAssistantTurn({
      engine,
      session: currentSession,
      turn,
      input,
      inspect,
      reportProgress,
      signal,
      isActive: () => activeTurn() === turn,
      assertActive: () => {
        signal.throwIfAborted();
        if (activeTurn() !== turn) throw missingTurnError();
      },
      assertNotReplaced,
      onStartFailed: () => onStartFailed(turn),
    });
  };
  return {
    async send(input, run, reportProgress, signal) {
      const turn = activeTurn();
      if (turn?.run.runId === run.runId) return stream(turn, {}, reportProgress, signal);
      return stream(await start(input, run), input, reportProgress, signal);
    },
    async resume(run, reply: AssistantReply, reportProgress, signal) {
      const turn = activeTurn();
      if (turn?.run.runId !== run.runId) throw missingTurnError();
      return stream(turn, { response: reply }, reportProgress, signal);
    },
  };
};
