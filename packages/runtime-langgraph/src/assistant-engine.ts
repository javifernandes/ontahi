import { Command } from '@langchain/langgraph';
import {
  assistant,
  type AssistantTextPart,
  type AssistantTurnEngine,
  type AssistantTurnUpdate,
} from '@ontahi/core/runtime/server';

import { createAssistantGraph, type LangGraphAssistantEngineOptions } from './assistant-graph.js';

type Session = {
  parts: Map<string, AssistantTextPart>;
  listeners: Set<(update: AssistantTurnUpdate) => void>;
  busy: boolean;
  error: string;
};

export type LangGraphAssistantEngine = AssistantTurnEngine & {
  check(): Promise<void>;
  create(): Promise<{ id: string }>;
  readUsage(id?: string): Promise<unknown>;
};

export function createLangGraphAssistantEngine(
  options: LangGraphAssistantEngineOptions,
): LangGraphAssistantEngine {
  const sessions = new Map<string, Session>();
  const active = new Map<string, Session>();
  function session(id: string) {
    const existing = sessions.get(id);
    if (existing) return existing;
    const created: Session = { parts: new Map(), listeners: new Set(), busy: false, error: '' };
    sessions.set(id, created);
    return created;
  }
  const notify = (state: Session, update: AssistantTurnUpdate) => {
    for (const listener of state.listeners) listener(update);
  };
  const config = (id: string) => ({ configurable: { thread_id: id }, recursionLimit: 48 });
  const graph = createAssistantGraph(
    {
      ...options,
      question: options.question ?? assistant.question(),
    },
    (turnId, text) => {
      const state = active.get(turnId);
      if (!state) return;
      const id = turnId + ':assistant';
      state.parts.set(id, { text: (state.parts.get(id)?.text ?? '') + text, streamed: true });
      notify(state, 'text');
    },
  );
  function launch(
    id: string,
    turnId: string,
    input: Command<unknown, never, never> | { turnId: string; text: string },
  ) {
    const state = session(id);
    if (state.busy) throw new Error('An assistant turn is already running.');
    state.busy = true;
    state.error = '';
    state.parts.clear();
    active.set(turnId, state);
    void graph
      .invoke(input, config(id))
      .catch((error: unknown) => {
        state.error = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        state.busy = false;
        state.parts.clear();
        active.delete(turnId);
        notify(state, 'snapshot');
      });
  }

  const engine = {
    async check() {},
    async create() {
      return { id: crypto.randomUUID() };
    },
    async observeTurn(id, signal, listener) {
      const state = session(id);
      if (!signal.aborted) {
        state.listeners.add(listener);
        signal.addEventListener('abort', () => state.listeners.delete(listener), { once: true });
      }
      return state.parts;
    },
    async snapshot(id) {
      const saved = await graph.getState(config(id));
      const { turnId, text, summary, usage, interactions } = saved.values;
      const { busy, error } = session(id);
      const pending: unknown = !busy
        ? saved.tasks.flatMap(task => task.interrupts)[0]?.value
        : undefined;
      const question =
        pending &&
        typeof pending === 'object' &&
        'id' in pending &&
        'prompt' in pending &&
        typeof pending.id === 'string' &&
        typeof pending.prompt === 'string'
          ? { id: pending.id, text: pending.prompt, callId: pending.id }
          : null;
      const messages: Awaited<ReturnType<AssistantTurnEngine['snapshot']>>['messages'][number][] =
        turnId ? [{ id: turnId, turnId, role: 'user', text }] : [];
      for (const reply of interactions ?? [])
        messages.push(
          { id: reply.id, turnId, role: 'assistant', callId: reply.id, text: reply.prompt },
          { id: reply.id + ':reply', turnId, role: 'user', callId: reply.id, text: reply.answer },
        );
      if (summary)
        messages.push({ id: turnId + ':assistant', turnId, role: 'assistant', text: summary });
      return {
        turnId,
        messages,
        usage,
        busy,
        error,
        question,
        finished: !busy && Boolean(error || (typeof summary === 'string' && !saved.next.length)),
        ...(question ? { pendingQuestionId: question.id } : {}),
      };
    },
    async send(id, text) {
      const turnId = crypto.randomUUID();
      launch(id, turnId, { turnId, text });
    },
    async answer(id, questionId, text) {
      const state = await engine.snapshot(id);
      if (!state.turnId || state.pendingQuestionId !== questionId)
        throw new Error('The assistant question is no longer pending.');
      launch(id, state.turnId, new Command<unknown, never, never>({ resume: text }));
    },
    async readUsage(id?: string) {
      if (!id) return null;
      const { values } = await graph.getState(config(id));
      const latest = values.usage?.at(-1);
      if (latest?.totalTokens === undefined) return null;
      const { provider, model, totalTokens } = latest;
      return {
        provider,
        model,
        context: {
          usedTokens: totalTokens,
          limitTokens: options.contextLimitTokens ?? null,
        },
      };
    },
  } satisfies AssistantTurnEngine & {
    check(): Promise<void>;
    create(): Promise<{ id: string }>;
    readUsage(id?: string): Promise<unknown>;
  };
  return engine;
}
