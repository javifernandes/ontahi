import type { AssistantTurnUpdate } from '@ontahi/core/runtime/server';

import type {
  OpenCodeAgent,
  OpenCodeCatalog,
  OpenCodeMessage,
  OpenCodeModel,
  OpenCodeQuestion,
} from './protocol.js';
import {
  conversationParts,
  latestContext,
  openQuestion,
  turnUsage,
  validCount,
} from './snapshot.js';
import { observeOpenCodeTurn, type OpenCodeEvent } from './turn-stream.js';

export type { OpenCodeAgent, OpenCodeModel } from './protocol.js';

export type OpenCodeEngineOptions = {
  origin: string;
  directory: string;
  authorization?: string;
  model: OpenCodeModel;
  agentName: string;
  sessionTitle?: string;
  validateAgent?: (agent: OpenCodeAgent | undefined) => void;
  request?: typeof fetch;
};

export function createOpenCodeEngine({
  origin,
  directory,
  authorization,
  model,
  agentName,
  sessionTitle,
  validateAgent,
  request = fetch,
}: OpenCodeEngineOptions) {
  const endpoint = new URL(origin);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1') {
    throw new Error('OpenCode must listen on http://127.0.0.1.');
  }

  function address(path: string) {
    const url = new URL(path, endpoint);
    url.searchParams.set('directory', directory);
    return url;
  }

  async function call<TResult>(path: string, body?: unknown): Promise<TResult> {
    const response = await request(address(path), {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(authorization ? { authorization } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`OpenCode: ${path} devolvió HTTP ${response.status}.`);
    const text = await response.text();
    return (text ? JSON.parse(text) : null) as TResult;
  }

  async function subscribe(
    session: string,
    signal: AbortSignal,
    onEvent: (event: OpenCodeEvent) => void,
  ) {
    const response = await request(address('/event'), {
      headers: { accept: 'text/event-stream', ...(authorization ? { authorization } : {}) },
      signal,
    });
    if (!response.ok || !response.body) throw new Error('OpenCode no pudo abrir el stream.');
    const body = response.body;
    const closed = (async () => {
      let buffer = '';
      const decoder = new TextDecoder();
      for await (const chunk of body) {
        buffer += decoder.decode(chunk, { stream: true });
        for (
          let boundary = /\r?\n\r?\n/.exec(buffer);
          boundary;
          boundary = /\r?\n\r?\n/.exec(buffer)
        ) {
          const frame = buffer.slice(0, boundary.index);
          buffer = buffer.slice(boundary.index + boundary[0].length);
          const data = frame
            .split(/\r?\n/)
            .filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).trimStart())
            .join('\n');
          if (!data) continue;
          const event = JSON.parse(data);
          const properties = event.properties;
          if (
            (properties?.sessionID ??
              properties?.part?.sessionID ??
              properties?.info?.sessionID) === session
          ) {
            onEvent(event);
          }
        }
      }
    })();
    return { closed };
  }

  return {
    async readUsage(session?: string) {
      const [catalog, messages] = await Promise.all([
        call<OpenCodeCatalog>('/provider'),
        session ? call<OpenCodeMessage[]>(`/session/${session}/message`) : [],
      ]);
      const current = latestContext(messages);
      const provider = current?.provider ?? model.providerID;
      const modelId = current?.model ?? model.modelID;
      const limitTokens = catalog.all.find(item => item.id === provider)?.models[modelId]?.limit
        ?.context;
      const context =
        validCount(limitTokens) && limitTokens > 0
          ? { limitTokens, usedTokens: current?.usedTokens ?? null }
          : current && { usedTokens: current.usedTokens, limitTokens: null };
      return { provider, model: modelId, context, quotas: null };
    },
    observeTurn: (
      session: string,
      signal: AbortSignal,
      onUpdate: (update: AssistantTurnUpdate) => void,
    ) => observeOpenCodeTurn(subscribe, session, signal, onUpdate),
    async check() {
      const agents = await call<OpenCodeAgent[]>('/agent');
      const agent = agents.find(candidate => candidate.name === agentName);
      validateAgent?.(agent);
      const rule = agent?.permission?.findLast(
        rule => rule.permission === 'question' && rule.pattern === '*',
      );
      if (rule?.action !== 'allow')
        throw new Error('OpenCode must allow the question tool for the selected agent.');
    },
    create: () => call<{ id: string }>('/session', { title: sessionTitle ?? 'Ontahí Assistant' }),
    send: (session: string, text: string) =>
      call(`/session/${session}/prompt_async`, {
        agent: agentName,
        model,
        tools: { question: true },
        parts: [{ type: 'text', text }],
      }),
    async snapshot(session: string) {
      const [messages, questions, statuses] = await Promise.all([
        call<OpenCodeMessage[]>(`/session/${session}/message`),
        call<OpenCodeQuestion[]>('/question'),
        call<Record<string, { type: string }>>('/session/status'),
      ]);
      const user = messages.findLast(({ info }) => info.role === 'user');
      const assistant = messages.findLast(
        ({ info }) => info.role === 'assistant' && info.parentID === user?.info.id,
      );
      const pending = questions.find(question => question.sessionID === session);
      const question = openQuestion(pending);
      let error = '';
      if (pending && !question)
        error = 'OpenCode pidió una interacción que esta versión no admite.';
      else if (messages.at(-1)?.info.error) error = 'OpenCode no pudo completar el turno.';
      return {
        turnId: user?.info.id,
        usage: turnUsage(messages, user?.info.id),
        finished: Boolean(
          assistant?.info.error ||
          (assistant?.info.time?.completed &&
            assistant.info.finish &&
            assistant.info.finish !== 'tool-calls'),
        ),
        messages: messages.flatMap(conversationParts),
        error,
        question,
        pendingQuestionId: pending?.id,
        busy: ['busy', 'retry'].includes(statuses[session]?.type ?? ''),
      };
    },
    async answer(session: string, questionId: string, answer: string) {
      const questions = await call<OpenCodeQuestion[]>('/question');
      const pending = questions.find(
        question => question.id === questionId && question.sessionID === session,
      );
      if (!pending) throw new Error('La pregunta ya no está pendiente.');
      if (!openQuestion(pending)) {
        throw new Error('The OpenCode adapter supports a single open-text question.');
      }
      if ((await call(`/question/${questionId}/reply`, { answers: [[answer]] })) !== true) {
        throw new Error('OpenCode no confirmó la respuesta.');
      }
    },
  };
}
