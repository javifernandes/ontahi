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
  const report = vi.fn(async () => {});
  const conversation = bindAssistantEngineTurn({
    engine: {
      send,
      observeTurn,
      snapshot: async () => ({ ...finished, busy: false, finished: true }),
      answer: async () => {},
    },
    session: () => 'session',
    activeTurn: () => active,
    start: async () => (active = original),
    inspect,
    onStartFailed: async () => {},
    missingTurnError: () => new Error('Turn replaced'),
  });
  return {
    send,
    observeTurn,
    inspect,
    report,
    setActive: (turn: typeof active) => {
      active = turn;
    },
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
