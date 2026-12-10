import { describe, expect, it, vi } from 'vitest';

import type { OpenCodeMessage, OpenCodeQuestion } from './protocol.js';

import { createOpenCodeEngine } from './index.js';

const model = { providerID: 'fixture', modelID: 'model' };
const question: OpenCodeQuestion = {
  id: 'q',
  sessionID: 'session',
  questions: [{ question: 'Name?', options: [] }],
  tool: { callID: 'call' },
};
const user: OpenCodeMessage = {
  info: { id: 'turn', role: 'user' },
  parts: [{ id: 'user', type: 'text', text: 'Create a class.' }],
};
const reply: OpenCodeMessage = {
  info: {
    id: 'reply',
    role: 'assistant',
    parentID: 'turn',
    ...model,
    finish: 'stop',
    time: { completed: 1 },
  },
  parts: [
    {
      id: 'question',
      type: 'tool',
      tool: 'question',
      callID: 'call',
      state: {
        status: 'completed',
        input: { questions: [{ question: 'Name?' }] },
        metadata: { answers: [['Pedido']] },
      },
    },
    { id: 'pending-text', type: 'text' },
    { id: 'summary', type: 'text', text: 'Created Pedido.' },
    { id: 'step', type: 'step-finish', tokens: { input: 12, output: 3, total: 15 } },
  ],
};

function fixture(request: typeof fetch, overrides = {}) {
  return createOpenCodeEngine({
    origin: 'http://127.0.0.1:4711',
    directory: 'fixture',
    authorization: 'Basic fixture',
    model,
    agentName: 'fixture-agent',
    request,
    ...overrides,
  });
}

describe('OpenCode engine', () => {
  it('opens a session, sends a prompt and answers the single pending question', async () => {
    let pending = true;
    const validateAgent = vi.fn();
    const agent = {
      name: 'fixture-agent',
      permission: [{ permission: 'question', pattern: '*', action: 'allow' }],
    };
    const request: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      expect(url.searchParams.get('directory')).toBe('fixture');
      expect(new Headers(init?.headers).get('authorization')).toBe('Basic fixture');
      switch (url.pathname) {
        case '/agent':
          return Response.json([agent]);
        case '/session':
          expect(JSON.parse(String(init?.body))).toEqual({ title: 'Ontahí Assistant' });
          return Response.json({ id: 'session' });
        case '/session/session/prompt_async':
          expect(JSON.parse(String(init?.body))).toEqual({
            agent: 'fixture-agent',
            model,
            tools: { question: true },
            parts: [{ type: 'text', text: 'Create a class.' }],
          });
          return new Response(null, { status: 204 });
        case '/session/session/message':
          return Response.json(pending ? [user] : [user, reply]);
        case '/session/status':
          return Response.json({});
        case '/question':
          return Response.json(pending ? [question] : []);
        case '/question/q/reply':
          expect(JSON.parse(String(init?.body))).toEqual({ answers: [['Pedido']] });
          pending = false;
          return Response.json(true);
        default:
          throw new Error('Unexpected endpoint');
      }
    };
    const engine = fixture(request, { validateAgent });
    await engine.check();
    expect(validateAgent).toHaveBeenCalledWith(agent);
    await expect(engine.create()).resolves.toEqual({ id: 'session' });
    await expect(engine.send('session', 'Create a class.')).resolves.toBeNull();
    await expect(engine.snapshot('session')).resolves.toMatchObject({
      turnId: 'turn',
      finished: false,
      pendingQuestionId: 'q',
      question: { id: 'q', text: 'Name?', callId: 'call' },
    });
    await engine.answer('session', 'q', 'Pedido');
    const completed = await engine.snapshot('session');
    expect(completed.finished).toBe(true);
    expect(completed.messages.map(part => part.text)).toEqual([
      'Create a class.',
      'Name?',
      'Pedido',
      'Created Pedido.',
    ]);
    expect(completed.usage).toEqual([
      { provider: 'fixture', model: 'model', inputTokens: 12, outputTokens: 3, totalTokens: 15 },
    ]);
    await expect(engine.answer('session', 'q', 'Again')).rejects.toThrow('ya no está pendiente');
  });

  it('returns the model limit and the latest reported context when available', async () => {
    const engine = fixture(async input =>
      new URL(String(input)).pathname === '/provider'
        ? Response.json({
            all: [{ id: 'fixture', models: { model: { limit: { context: 200 } } } }],
          })
        : Response.json([user, reply]),
    );
    await expect(engine.readUsage()).resolves.toMatchObject({
      context: { limitTokens: 200, usedTokens: null },
    });
    await expect(engine.readUsage('session')).resolves.toMatchObject({
      context: { limitTokens: 200, usedTokens: 15 },
    });
  });

  it('ignores incomplete tool results and invalid token counts on a busy session', async () => {
    const incomplete: OpenCodeMessage = {
      ...reply,
      parts: [
        { id: 'summary', type: 'text', text: 'Synthetic', synthetic: true },
        { id: 'ignored', type: 'text', text: 'Ignored', ignored: true },
        { id: 'tool', type: 'tool', tool: 'question', state: { status: 'completed' } },
        {
          id: 'question',
          type: 'tool',
          tool: 'question',
          state: {
            status: 'completed',
            input: { questions: [{ question: 'Name?' }, {}] },
            metadata: { answers: [[], ['unexpected']] },
          },
        },
        { id: 'tokens', type: 'step-finish', tokens: { input: -1, total: -1 } },
      ],
    };
    const engine = fixture(async input => {
      switch (new URL(String(input)).pathname) {
        case '/session/session/message':
          return Response.json([user, incomplete]);
        case '/session/status':
          return Response.json({ session: { type: 'retry' } });
        case '/question':
          return Response.json([{ ...question, questions: [] }]);
        case '/provider':
          return Response.json({ all: [] });
        default:
          throw new Error('Unexpected endpoint');
      }
    });
    await expect(engine.readUsage('session')).resolves.toMatchObject({ context: null });
    await expect(engine.snapshot('session')).resolves.toMatchObject({
      busy: true,
      question: null,
      error: expect.stringContaining('interacción'),
      messages: [expect.objectContaining({ text: 'Create a class.' })],
      usage: [],
    });
  });

  it('rejects unsupported questions, failed replies, and HTTP failures', async () => {
    let pending: OpenCodeQuestion = {
      ...question,
      questions: [{ question: 'Pick one', options: ['one'] }],
    };
    const engine = fixture(async input => {
      switch (new URL(String(input)).pathname) {
        case '/question':
          return Response.json([pending]);
        case '/question/q/reply':
          return Response.json(false);
        default:
          return new Response(null, { status: 503 });
      }
    });
    await expect(engine.answer('session', 'q', 'one')).rejects.toThrow('single open-text question');
    pending = question;
    await expect(engine.answer('session', 'q', 'one')).rejects.toThrow('no confirmó');
    await expect(engine.create()).rejects.toThrow('503');
    expect(() => fixture(fetch, { origin: 'https://example.test' })).toThrow('127.0.0.1');
  });

  it('assembles split event frames, scopes deltas to a session, and falls back on closure', async () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const engine = fixture(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              stream = controller;
            },
          }),
        ),
    );
    const updates: string[] = [];
    const parts = await engine.observeTurn('session', new AbortController().signal, kind =>
      updates.push(kind),
    );
    const chunk = (text: string) => stream.enqueue(new TextEncoder().encode(text));
    const frame = (type: string, properties: object) =>
      `data: ${JSON.stringify({ type, properties })}\r\n\r\n`;
    const update = frame('message.part.updated', {
      part: { id: 'p', sessionID: 'session', type: 'text', text: 'H' },
    });
    chunk(': heartbeat\n\n' + update.slice(0, 17));
    chunk(update.slice(17));
    chunk(
      frame('message.part.delta', {
        sessionID: 'other',
        field: 'text',
        partID: 'p',
        delta: 'Wrong',
      }),
    );
    chunk(
      frame('message.part.delta', { sessionID: 'session', field: 'text', partID: 'p', delta: 'i' }),
    );
    chunk(frame('question.asked', { sessionID: 'session' }));
    await vi.waitFor(() => expect(updates).toEqual(['text', 'text', 'snapshot']));
    expect(parts.get('p')).toEqual({ text: 'Hi', streamed: true });
    chunk(
      frame('message.part.updated', {
        sessionID: 'session',
        part: { id: 'p', type: 'text', text: 'Hidden', ignored: true },
      }),
    );
    chunk(
      frame('message.part.delta', {
        sessionID: 'session',
        field: 'text',
        partID: 'p',
        delta: 'Stale',
      }),
    );
    chunk(frame('message.part.removed', { sessionID: 'session', partID: 'p' }));
    chunk(frame('session.idle', { sessionID: 'session' }));
    await vi.waitFor(() =>
      expect(updates).toEqual(['text', 'text', 'snapshot', 'text', 'snapshot']),
    );
    expect(parts.has('p')).toBe(false);
    stream.close();
    await vi.waitFor(() => expect(updates).toHaveLength(6));
  });
});
