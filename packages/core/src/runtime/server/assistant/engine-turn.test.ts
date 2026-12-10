import { describe, expect, it, vi } from 'vitest';

import {
  bindAssistantEngineTurn,
  type AssistantTurnEngine,
  type AssistantTurnSnapshot,
} from './engine-turn.js';

const run = { taskId: 'Conversation.send', runId: 'original' };
const original = { run, previous: 'prior' };
const replacement = { run: { ...run, runId: 'replacement' }, previous: 'current' };
const message = { id: 'message', role: 'assistant' as const, turnId: 'current', text: 'Done.' };
const finished = { turnId: 'current', messages: [message], error: '', question: null };

function fixture() {
  let active: typeof original | undefined;
  const send = vi.fn<AssistantTurnEngine['send']>(async () => {});
  const observeTurn = vi.fn<AssistantTurnEngine['observeTurn']>(async () => new Map());
  const inspect = vi.fn<() => Promise<AssistantTurnSnapshot>>(async () => finished);
  const report = vi.fn(async (_progress: unknown) => {});
  const snapshot = vi.fn<AssistantTurnEngine['snapshot']>(async () => ({
    ...finished,
    busy: false,
    finished: true,
  }));
  const answer = vi.fn<AssistantTurnEngine['answer']>(async () => {});
  const onStartFailed = vi.fn(async () => {});
  const conversation = bindAssistantEngineTurn({
    engine: {
      send,
      observeTurn,
      snapshot,
      answer,
    },
    session: () => 'session',
    activeTurn: () => active,
    start: async () => (active = original),
    inspect,
    onStartFailed,
    missingTurnError: () => new Error('Turn replaced'),
  });
  return {
    send,
    answer,
    snapshot,
    onStartFailed,
    observeTurn,
    inspect,
    report,
    setActive: (turn: typeof active) => {
      active = turn;
    },
    resume: (runRef = run) =>
      conversation.resume(
        runRef,
        {
          interactionId: 'question',
          replyTo: 'question',
          value: 'Pedido',
        },
        report,
        new AbortController().signal,
      ),
    run: () =>
      conversation.send({ text: 'Create a class.' }, run, report, new AbortController().signal),
  };
}

describe('assistant.engineTurn ownership', () => {
  it('does not send a prompt after an asynchronous subscription loses ownership', async () => {
    const turn = fixture();
    turn.observeTurn.mockImplementationOnce(async () => {
      turn.setActive(replacement);
      return new Map();
    });
    await expect(turn.run()).rejects.toThrow('Turn replaced');
    expect(turn.send).not.toHaveBeenCalled();
  });

  it('does not report another turn when inspection loses ownership', async () => {
    const turn = fixture();
    turn.inspect.mockImplementationOnce(async () => {
      turn.setActive(replacement);
      return finished;
    });
    await expect(turn.run()).rejects.toThrow('Turn replaced');
    expect(turn.report).not.toHaveBeenCalled();
  });

  it('completes on an explicitly settled snapshot with the checkpoint retained', async () => {
    const turn = fixture();
    turn.inspect.mockResolvedValueOnce({ ...finished, settled: true });
    await expect(turn.run()).resolves.toBeNull();
    expect(turn.report).toHaveBeenCalledExactlyOnceWith({
      phase: 'finished',
      messages: [message],
      usage: undefined,
    });
  });

  it('uses the settled snapshot when inspection releases the checkpoint', async () => {
    const turn = fixture();
    turn.inspect.mockImplementationOnce(async () => {
      turn.setActive(undefined);
      return finished;
    });
    await expect(turn.run()).resolves.toBeNull();
    expect(turn.inspect).toHaveBeenCalledTimes(1);
    expect(turn.report).toHaveBeenCalledExactlyOnceWith({
      phase: 'finished',
      messages: [message],
      usage: undefined,
    });
  });
});

describe('assistant.engineTurn execution', () => {
  const question = { id: 'question', text: 'Name?' };
  const userMessage = {
    id: 'user',
    role: 'user' as const,
    text: 'Create a class.',
    turnId: 'current',
  };

  it('streams merged parts, exposes a question, and resumes the same engine turn', async () => {
    const turn = fixture();
    let notify: ((kind: 'snapshot') => void) | undefined;
    turn.observeTurn.mockImplementationOnce(async (_session, _signal, update) => {
      notify = update;
      return new Map([
        [message.id, { text: 'Partial text', streamed: true }],
        ['extra', { text: 'More', streamed: true }],
      ]);
    });
    turn.inspect
      .mockResolvedValueOnce({ ...finished, messages: [userMessage, message] })
      .mockResolvedValueOnce({ ...finished, question });
    turn.report.mockImplementationOnce(async () => {
      notify?.('snapshot');
    });
    await expect(turn.run()).resolves.toEqual(question);
    expect(turn.report.mock.calls[0]?.[0]).toMatchObject({
      phase: 'responding',
      messages: [
        userMessage,
        { ...message, text: 'Partial text' },
        { id: 'extra', role: 'assistant', text: 'More', turnId: 'current' },
      ],
    });
    expect(turn.report).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'question' }));
    turn.snapshot.mockResolvedValueOnce({
      ...finished,
      question,
      pendingQuestionId: 'question',
      busy: false,
      finished: false,
    });
    turn.inspect.mockResolvedValueOnce({ ...finished, settled: true });
    await expect(turn.resume()).resolves.toBeNull();
    expect(turn.answer).toHaveBeenCalledExactlyOnceWith('session', 'question', 'Pedido');
    expect(turn.send).toHaveBeenCalledTimes(1);
  });

  it('reattaches to the existing run when its event subscription is unavailable', async () => {
    const turn = fixture();
    turn.setActive(original);
    turn.observeTurn.mockRejectedValueOnce(new Error('Stream unavailable'));
    turn.inspect.mockResolvedValueOnce({ ...finished, question });
    await expect(turn.run()).resolves.toEqual(question);
    expect(turn.send).not.toHaveBeenCalled();
    expect(turn.report).toHaveBeenCalledWith(expect.objectContaining({ phase: 'question' }));
  });

  it.each([
    { previous: 'current', final: 'current', completes: true },
    { previous: 'current', final: 'next', completes: false },
    { previous: 'prior', final: 'next', completes: false },
    { previous: undefined, final: 'next', completes: false },
  ])(
    'correlates settlement after an external checkpoint release ($previous → $final)',
    async ({ previous, final, completes }) => {
      const turn = fixture();
      turn.inspect
        .mockResolvedValueOnce({
          ...finished,
          turnId: previous,
          messages: previous ? [{ ...message, turnId: previous }] : [],
        })
        .mockResolvedValueOnce({
          ...finished,
          turnId: final,
          messages: [{ ...message, turnId: final }],
        });
      turn.report.mockImplementationOnce(async () => {
        turn.setActive(undefined);
      });
      const result = turn.run();
      if (completes) {
        await expect(result).resolves.toBeNull();
        expect(turn.report).toHaveBeenLastCalledWith(
          expect.objectContaining({ phase: 'finished' }),
        );
      } else {
        await expect(result).rejects.toThrow('without a correlated snapshot');
        expect(turn.report).toHaveBeenCalledTimes(1);
      }
    },
  );

  it('updates streamed text without refetching or repeating identical progress', async () => {
    vi.useFakeTimers();
    try {
      const turn = fixture();
      const parts = new Map<string, { text: string; streamed: boolean }>();
      let notify: ((kind: 'snapshot' | 'text') => void) | undefined;
      turn.observeTurn.mockImplementationOnce(async (_session, _signal, update) => {
        notify = update;
        return parts;
      });
      const running = { ...finished, messages: [message] };
      turn.inspect
        .mockResolvedValueOnce(running)
        .mockResolvedValueOnce({ ...finished, settled: true });
      turn.report
        .mockImplementationOnce(async () => {
          parts.set(message.id, { text: 'A longer response', streamed: true });
          notify?.('text');
        })
        .mockImplementationOnce(async () => {
          notify?.('text');
        });
      const result = turn.run();
      await vi.advanceTimersByTimeAsync(160);
      expect(turn.inspect).toHaveBeenCalledTimes(1);
      expect(turn.report).toHaveBeenCalledTimes(2);
      notify?.('snapshot');
      await vi.advanceTimersByTimeAsync(80);
      await expect(result).resolves.toBeNull();
      expect(turn.inspect).toHaveBeenCalledTimes(2);
      expect(turn.report.mock.calls).toEqual([
        [expect.objectContaining({ phase: 'responding', messages: [message] })],
        [
          expect.objectContaining({
            phase: 'responding',
            messages: [{ ...message, text: 'A longer response' }],
          }),
        ],
        [expect.objectContaining({ phase: 'finished', messages: [message] })],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a terminal engine error from the same turn', async () => {
    const turn = fixture();
    turn.inspect.mockResolvedValueOnce({ ...finished, settled: true, error: 'Engine failed' });
    await expect(turn.run()).rejects.toThrow('Engine failed');
    expect(turn.report).toHaveBeenCalledWith(expect.objectContaining({ phase: 'failed' }));
  });

  it('cleans up a checkpoint if sending its prompt fails', async () => {
    const turn = fixture();
    turn.send.mockRejectedValueOnce(new Error('Could not send'));
    await expect(turn.run()).rejects.toThrow('Could not send');
    expect(turn.onStartFailed).toHaveBeenCalledExactlyOnceWith(original);
  });

  it('rejects replies for a different run before contacting the engine', async () => {
    const turn = fixture();
    turn.setActive(replacement);
    await expect(turn.resume()).rejects.toThrow('Turn replaced');
    expect(turn.answer).not.toHaveBeenCalled();
  });

  it('does not send an answer when the engine no longer has the pending question', async () => {
    const turn = fixture();
    turn.setActive(original);
    turn.inspect.mockResolvedValueOnce({ ...finished, settled: true });
    await expect(turn.resume()).resolves.toBeNull();
    expect(turn.answer).not.toHaveBeenCalled();
  });
});
