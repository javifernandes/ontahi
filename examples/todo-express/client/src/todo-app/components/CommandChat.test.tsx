// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CommandChat } from './CommandChat.js';

const { execute, respond } = vi.hoisted(() => ({ execute: vi.fn(), respond: vi.fn() }));
vi.mock('@ontahi/react/graph', () => ({
  useModelCommand: () => ({ submit: execute, respond }),
}));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  });
  execute.mockReset();
  respond.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<CommandChat />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const write = async () => {
  await act(async () => {
    const input = container.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      input,
      'add buy bread',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const submit = async () =>
  act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

it('waits for actual execution before showing the result', async () => {
  expect(container.querySelector('[aria-label="Current list"]')).toBeNull();
  expect(container.querySelector('button')!.disabled).toBe(true);
  let finish!: (value: unknown) => void;
  execute.mockReturnValue(
    new Promise(resolve => {
      finish = resolve;
    }),
  );
  await write();
  await submit();
  expect(container.querySelector('[aria-label="Interpreting…"]')).not.toBeNull();
  await submit();
  expect(execute).toHaveBeenCalledOnce();
  expect(execute.mock.calls[0]![0]).toEqual({
    text: 'add buy bread',
    language: 'en-US',
  });
  await act(async () =>
    finish({ ok: true, value: { status: 'executed', message: 'Item added.' } }),
  );
  expect(container.textContent).toContain('Item added.');
});

it('shows an unresolved result without claiming an effect', async () => {
  execute.mockResolvedValue({ ok: true, value: { status: 'unresolved', message: 'Which item?' } });
  await write();
  await submit();
  expect(container.textContent).toContain('Which item?');
});

it('logs a model command response that could not be applied', async () => {
  const error = new Error('Model command response is invalid.');
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  execute.mockRejectedValue(error);
  await write();
  await submit();
  expect(container.textContent).toContain('The server response was lost.');
  expect(log).toHaveBeenCalledWith(
    '[todo:model-command] Model command response could not be applied.',
    error,
  );
  log.mockRestore();
});

it('shows and resolves a durable model approval in the conversation', async () => {
  respond.mockResolvedValue({
    ok: true,
    value: {
      status: 'executed',
      message: 'List renamed.',
      request: { kind: 'invoke', operationId: 'TodoList.rename', input: { name: 'Today' } },
    },
  });
  execute.mockResolvedValue({
    ok: true,
    value: {
      status: 'pending',
      message: 'Approve this operation?',
      run: { taskId: 'ontahi.model-command', runId: 'run-1' },
      interaction: {
        id: 'approve-model-command',
        kind: 'approval',
        prompt: 'Approve this operation?',
        proposal: {
          id: 'run-1:model-command',
          summary: 'Rename Inbox to Today.',
          requests: [{ kind: 'invoke', operationId: 'TodoList.rename', input: { name: 'Today' } }],
        },
        createdAt: '2026-09-29T00:00:00.000Z',
      },
    },
  });
  await act(async () => root.render(<CommandChat />));
  await write();
  await submit();
  expect(container.textContent).toContain('Approve this operation?');
  expect(container.textContent).toContain('Rename Inbox to Today.');

  await act(async () =>
    (
      container.querySelector('.command-chat-approval button:last-child') as HTMLButtonElement
    ).click(),
  );
  expect(respond).toHaveBeenCalledWith(
    { taskId: 'ontahi.model-command', runId: 'run-1' },
    { interactionId: 'approve-model-command', decision: 'approve' },
  );
  expect(container.textContent).toContain('List renamed.');
});

it.each(['created', 'rejected', 'failed', 'unobserved'] as const)(
  'renders Todo list proposals inline and reports %s',
  async outcome => {
    const decision = outcome === 'rejected' ? 'reject' : 'approve';
    execute.mockResolvedValue({
      ok: true,
      value: {
        status: 'pending',
        message: 'Create “Preparing the talk”?',
        run: { taskId: 'ontahi.model-command', runId: 'run-list' },
        interaction: {
          id: 'approve-model-command',
          kind: 'approval',
          prompt: 'Create “Preparing the talk”?',
          proposal: {
            id: 'run-list:model-command',
            summary: 'Plain text fallback.',
            requests: [
              {
                kind: 'invoke',
                operationId: 'TodoList.createWithItems',
                input: {
                  name: 'Preparing the talk',
                  titles: ['Check projector', 'Rehearse demo', 'Polish cover'],
                  scheduleUqbar: true,
                },
              },
            ],
          },
          createdAt: '2026-09-29T00:00:00.000Z',
        },
      },
    });
    if (outcome === 'failed' || outcome === 'unobserved') {
      respond.mockResolvedValue({
        ok: false,
        message:
          outcome === 'failed'
            ? 'The Uqbar schedule requires three demo tasks.'
            : 'The response was lost.',
        ...(outcome === 'failed'
          ? { taskFailureCode: 'model_interpretation_failed:command_execution_failed' }
          : {}),
      });
    } else
      respond.mockResolvedValue({
        ok: true,
        value:
          decision === 'approve'
            ? {
                status: 'executed',
                message: 'The list and its tasks were created.',
                request: {
                  kind: 'invoke',
                  operationId: 'TodoList.createWithItems',
                  input: { name: 'Preparing the talk' },
                },
                operationOutput: { listId: 'created-list', created: 3 },
              }
            : { status: 'unresolved', message: 'Proposal rejected.' },
      });

    await act(async () => root.render(<CommandChat />));
    await write();
    await submit();

    const card = container.querySelector('.command-chat-approval .todo-list-approval');
    expect(card?.querySelector('strong')?.textContent).toBe('Preparing the talk');
    expect(card?.querySelectorAll('li')).toHaveLength(3);
    expect(card?.textContent).toContain('depends on the first task');
    expect(container.textContent).not.toContain('Plain text fallback.');

    const button = card?.querySelector<HTMLButtonElement>(
      decision === 'approve' ? 'button:last-child' : 'button:first-child',
    );
    expect(button).toBeDefined();
    await act(async () => button?.click());
    expect(respond).toHaveBeenCalledWith(
      { taskId: 'ontahi.model-command', runId: 'run-list' },
      { interactionId: 'approve-model-command', decision },
    );
    expect(execute).toHaveBeenCalledTimes(1);
    const createdCard = container.querySelector('.todo-list-created');
    if (outcome === 'created') {
      expect(createdCard?.textContent).toContain('Created “Preparing the talk”');
      expect(createdCard?.textContent).toContain('3 tasks created');
    } else if (outcome === 'rejected' || outcome === 'failed') {
      expect(createdCard?.getAttribute('data-outcome')).toBe(outcome);
      expect(createdCard?.textContent).toContain(
        outcome === 'rejected'
          ? 'The list was not created.'
          : 'The Uqbar schedule requires three demo tasks.',
      );
    } else {
      expect(createdCard).toBeNull();
      expect(container.textContent).toContain('The response was lost.');
    }
  },
);

it('shows a model choice and continues with the selected option', async () => {
  respond.mockResolvedValue({
    ok: true,
    value: { status: 'executed', message: 'Item added.' },
  });
  execute.mockResolvedValue({
    ok: true,
    value: {
      status: 'pending',
      message: 'Which list?',
      run: { taskId: 'ontahi.model-command', runId: 'run-choice' },
      interaction: {
        id: 'choose-model-command',
        kind: 'choice',
        prompt: 'Which list?',
        options: [
          { id: 'inbox', label: 'Inbox' },
          { id: 'later', label: 'Later' },
        ],
        createdAt: '2026-09-29T00:00:00.000Z',
      },
    },
  });
  await act(async () => root.render(<CommandChat />));
  await write();
  await submit();
  expect(container.textContent).toContain('Which list?');
  expect(container.querySelector('[aria-label="Choice required"]')).not.toBeNull();

  const later = [...container.querySelectorAll('.command-chat-approval button')].find(
    button => button.textContent === 'Later',
  ) as HTMLButtonElement;
  await act(async () => later.click());
  expect(respond).toHaveBeenCalledWith(
    { taskId: 'ontahi.model-command', runId: 'run-choice' },
    { interactionId: 'choose-model-command', optionId: 'later' },
  );
  expect(container.textContent).toContain('Item added.');
});

it('collects a durable string Hole and continues the same exchange', async () => {
  respond.mockResolvedValue({
    ok: true,
    value: { status: 'executed', message: 'Item added.' },
  });
  execute.mockResolvedValue({
    ok: true,
    value: {
      status: 'pending',
      message: 'What should the item say?',
      run: { taskId: 'ontahi.model-command', runId: 'run-input' },
      interaction: {
        id: 'TodoItem.addItem:title',
        kind: 'input',
        prompt: 'What should the item say?',
        input: { type: 'string' },
        createdAt: '2026-10-04T00:00:00.000Z',
      },
    },
  });
  await act(async () => root.render(<CommandChat />));
  await write();
  await submit();

  const input = container.querySelector('[aria-label="What should the item say?"]')!;
  expect(container.querySelector('[aria-label="Input required"]')).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      'Buy milk',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(respond).toHaveBeenCalledWith(
    { taskId: 'ontahi.model-command', runId: 'run-input' },
    { interactionId: 'TodoItem.addItem:title', value: 'Buy milk' },
  );
  expect(container.textContent).toContain('Item added.');
});

it('resumes a typed finite-choice Hole after hiding and reopening the chat', async () => {
  respond.mockResolvedValue({
    ok: true,
    value: { status: 'executed', message: 'Item updated.' },
  });
  execute.mockResolvedValue({
    ok: true,
    value: {
      status: 'pending',
      message: 'Completed?',
      run: { taskId: 'ontahi.model-command', runId: 'run-boolean-input' },
      interaction: {
        id: 'TodoItem.update:completed',
        kind: 'input',
        prompt: 'Completed?',
        input: { type: 'boolean' },
        createdAt: '2026-10-07T00:00:00.000Z',
      },
    },
  });
  await act(async () => root.render(<CommandChat />));
  await write();
  await submit();

  await act(async () => root.render(<CommandChat hidden />));
  expect(container.querySelector('[aria-label="List assistant"]')?.hasAttribute('hidden')).toBe(
    true,
  );
  await act(async () => root.render(<CommandChat />));

  const select = container.querySelector('[aria-label="Completed?"]') as HTMLSelectElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(
      select,
      'false',
    );
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () =>
    select.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(respond).toHaveBeenCalledWith(
    { taskId: 'ontahi.model-command', runId: 'run-boolean-input' },
    { interactionId: 'TodoItem.update:completed', value: false },
  );
});

it('clears input state when the same exchange advances to another typed Hole', async () => {
  respond
    .mockResolvedValueOnce({
      ok: true,
      value: {
        status: 'pending',
        message: 'Completed?',
        run: { taskId: 'ontahi.model-command', runId: 'run-input-dialogue' },
        interaction: {
          id: 'TodoItem.add:title-completed',
          kind: 'input',
          prompt: 'Completed?',
          input: { type: 'boolean' },
          createdAt: '2026-10-07T00:00:01.000Z',
        },
      },
    })
    .mockResolvedValueOnce({
      ok: true,
      value: {
        status: 'pending',
        message: 'Optional note?',
        run: { taskId: 'ontahi.model-command', runId: 'run-input-dialogue' },
        interaction: {
          id: 'TodoItem.add:note',
          kind: 'input',
          prompt: 'Optional note?',
          input: { type: 'string', nullable: true },
          createdAt: '2026-10-07T00:00:02.000Z',
        },
      },
    })
    .mockResolvedValueOnce({
      ok: true,
      value: { status: 'executed', message: 'Item added.' },
    });
  execute.mockResolvedValue({
    ok: true,
    value: {
      status: 'pending',
      message: 'What title?',
      run: { taskId: 'ontahi.model-command', runId: 'run-input-dialogue' },
      interaction: {
        id: 'TodoItem.add:title',
        kind: 'input',
        prompt: 'What title?',
        input: { type: 'string' },
        createdAt: '2026-10-07T00:00:00.000Z',
      },
    },
  });
  await act(async () => root.render(<CommandChat />));
  await write();
  await submit();

  const title = container.querySelector('[aria-label="What title?"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'Notes');
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    title.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );

  const completed = container.querySelector('[aria-label="Completed?"]') as HTMLSelectElement;
  expect(completed.value).toBe('');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(
      completed,
      'false',
    );
    completed.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () =>
    completed
      .closest('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(respond).toHaveBeenNthCalledWith(
    2,
    { taskId: 'ontahi.model-command', runId: 'run-input-dialogue' },
    { interactionId: 'TodoItem.add:title-completed', value: false },
  );

  const note = container.querySelector('[aria-label="Optional note?"]') as HTMLInputElement;
  expect(note.value).toBe('');
  const useNull = [...note.closest('form')!.querySelectorAll('label')]
    .find(label => label.textContent?.includes('Use null'))!
    .querySelector('input')!;
  await act(async () => useNull.click());
  await act(async () =>
    note.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(respond).toHaveBeenNthCalledWith(
    3,
    { taskId: 'ontahi.model-command', runId: 'run-input-dialogue' },
    { interactionId: 'TodoItem.add:note', value: null },
  );
});

it('submits numeric Hole values without coercing an empty input', async () => {
  respond.mockResolvedValue({
    ok: true,
    value: { status: 'executed', message: 'Estimate saved.' },
  });
  execute.mockResolvedValue({
    ok: true,
    value: {
      status: 'pending',
      message: 'Estimate?',
      run: { taskId: 'ontahi.model-command', runId: 'run-number-input' },
      interaction: {
        id: 'TodoItem.estimate:hours',
        kind: 'input',
        prompt: 'Estimate?',
        input: { type: 'number' },
        createdAt: '2026-10-07T00:00:00.000Z',
      },
    },
  });
  await act(async () => root.render(<CommandChat />));
  await write();
  await submit();

  const estimate = container.querySelector('[aria-label="Estimate?"]') as HTMLInputElement;
  expect((estimate.closest('form')!.querySelector('button') as HTMLButtonElement).disabled).toBe(
    true,
  );
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      estimate,
      '2.5',
    );
    estimate.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    estimate
      .closest('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(respond).toHaveBeenCalledWith(
    { taskId: 'ontahi.model-command', runId: 'run-number-input' },
    { interactionId: 'TodoItem.estimate:hours', value: 2.5 },
  );
});

it('keeps one exchange open across consecutive Hole choices', async () => {
  respond
    .mockResolvedValueOnce({
      ok: true,
      value: {
        status: 'pending',
        message: 'Which destination?',
        run: { taskId: 'ontahi.model-command', runId: 'run-dialogue' },
        interaction: {
          id: 'Document.move:destination',
          kind: 'choice',
          prompt: 'Which destination?',
          options: [
            { id: 'later-a', label: 'Later A' },
            { id: 'later-b', label: 'Later B' },
          ],
          createdAt: '2026-10-03T00:00:00.000Z',
        },
      },
    })
    .mockResolvedValueOnce({
      ok: true,
      value: { status: 'executed', message: 'Item moved.' },
    });
  execute.mockResolvedValue({
    ok: true,
    value: {
      status: 'pending',
      message: 'Which source?',
      run: { taskId: 'ontahi.model-command', runId: 'run-dialogue' },
      interaction: {
        id: 'Document.move:source',
        kind: 'choice',
        prompt: 'Which source?',
        options: [
          { id: 'inbox-a', label: 'Inbox A' },
          { id: 'inbox-b', label: 'Inbox B' },
        ],
        createdAt: '2026-10-03T00:00:00.000Z',
      },
    },
  });
  await act(async () => root.render(<CommandChat />));
  await write();
  await submit();

  const inboxB = [...container.querySelectorAll('.command-chat-approval button')].find(
    button => button.textContent === 'Inbox B',
  ) as HTMLButtonElement;
  await act(async () => inboxB.click());
  expect(container.textContent).toContain('Which destination?');
  expect(container.textContent).not.toContain('Which source?');

  const laterA = [...container.querySelectorAll('.command-chat-approval button')].find(
    button => button.textContent === 'Later A',
  ) as HTMLButtonElement;
  await act(async () => laterA.click());
  expect(container.textContent).toContain('Item moved.');
  expect(respond).toHaveBeenNthCalledWith(
    1,
    { taskId: 'ontahi.model-command', runId: 'run-dialogue' },
    { interactionId: 'Document.move:source', optionId: 'inbox-b' },
  );
  expect(respond).toHaveBeenNthCalledWith(
    2,
    { taskId: 'ontahi.model-command', runId: 'run-dialogue' },
    { interactionId: 'Document.move:destination', optionId: 'later-a' },
  );
});

it('shows an executed read result', async () => {
  execute.mockResolvedValue({
    ok: true,
    value: {
      status: 'executed',
      message: '1 matching item:\n• buy bread',
      request: { version: 1, kind: 'graph-read' },
      response: { kind: 'graph-read-result', value: [{ title: 'buy bread' }] },
    },
  });
  await write();
  await submit();
  expect(container.textContent).toContain('buy bread');
});

it('shows an executed Operation that also returns a response', async () => {
  execute.mockResolvedValue({
    ok: true,
    value: {
      status: 'executed',
      message: 'Completed 3 items.',
      request: {
        kind: 'invoke',
        operationId: 'TodoList.completeAll',
        input: { list: { id: 'inbox' } },
      },
      response: { completed: 3 },
    },
  });
  await write();
  await submit();
  expect(container.textContent).toContain('Completed 3 items.');
});

it('does not retry an unknown transport outcome', async () => {
  execute.mockRejectedValue(new Error('Disconnected'));
  await write();
  await submit();
  expect(container.textContent).toContain('Check the list before submitting again.');
  expect(execute).toHaveBeenCalledOnce();
});

it('submits with Command+Enter without requiring a current list', async () => {
  execute.mockResolvedValue({ ok: true, value: { status: 'executed', message: 'List created.' } });
  await act(async () => {
    const input = container.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      input,
      'create list Groceries',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    container
      .querySelector('textarea')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
  });
  expect(execute).toHaveBeenCalledWith({
    text: 'create list Groceries',
    language: 'en-US',
  });
});

it('keeps only the latest exchange visible until history is expanded', async () => {
  execute.mockResolvedValueOnce({
    ok: true,
    value: { status: 'executed', message: 'First reply' },
  });
  await write();
  await submit();
  execute.mockResolvedValueOnce({
    ok: true,
    value: { status: 'unresolved', message: 'Second reply' },
  });
  await write();
  await submit();
  expect(container.textContent).not.toContain('First reply');
  expect(container.textContent).toContain('Second reply');
  await act(async () =>
    (
      container.querySelector('[aria-label="Show conversation history"]') as HTMLButtonElement
    ).click(),
  );
  expect(container.textContent).toContain('First reply');
  expect(container.querySelector('.command-chat-log')!.textContent).not.toContain('Shopping');
  await act(async () =>
    (container.querySelector('[aria-label="Show latest exchange"]') as HTMLButtonElement).click(),
  );
  expect(container.textContent).not.toContain('First reply');
});

it('dictates into the draft without sending and replaces interim results', async () => {
  let recognition!: import('./useSpeechInput.js').BrowserSpeechRecognition;
  const abort = vi.fn();
  vi.stubGlobal(
    'SpeechRecognition',
    class {
      lang = '';
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onresult: import('./useSpeechInput.js').BrowserSpeechRecognition['onresult'] = null;
      onerror: import('./useSpeechInput.js').BrowserSpeechRecognition['onerror'] = null;
      onend: (() => void) | null = null;
      start = vi.fn();
      stop = () => this.onend?.();
      abort = abort;
      constructor() {
        recognition = this;
      }
    },
  );
  await write();
  await act(async () =>
    (container.querySelector('[aria-label="Dictate message"]') as HTMLButtonElement).click(),
  );
  expect(recognition.lang).toBe('en-US');
  expect(
    container.querySelector('[aria-label="Send message"]')?.getAttribute('disabled'),
  ).not.toBeNull();
  await act(async () => recognition.onresult?.({ results: [[{ transcript: 'to Shop' }]] }));
  await act(async () => recognition.onresult?.({ results: [[{ transcript: 'to Shopping' }]] }));
  expect(container.querySelector('textarea')!.value).toBe('add buy bread to Shopping');
  expect(execute).not.toHaveBeenCalled();
  await act(async () =>
    (container.querySelector('[aria-label="Stop dictation"]') as HTMLButtonElement).click(),
  );
  expect(document.activeElement).toBe(container.querySelector('textarea'));
  expect(execute).not.toHaveBeenCalled();
  await act(async () => {
    const language = container.querySelector('[aria-label="Chat language"]') as HTMLSelectElement;
    language.value = 'es-ES';
    language.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(globalThis.localStorage.getItem('ontahi.todo.speechLanguage')).toBe('es-ES');
  await act(async () =>
    (container.querySelector('[aria-label="Dictate message"]') as HTMLButtonElement).click(),
  );
  expect(recognition.lang).toBe('es-ES');
  expect(
    (container.querySelector('[aria-label="Chat language"]') as HTMLSelectElement).disabled,
  ).toBe(true);
  await act(async () => root.render(<div />));
  await act(async () => root.render(<CommandChat />));
  expect((container.querySelector('[aria-label="Chat language"]') as HTMLSelectElement).value).toBe(
    'es-ES',
  );
  vi.unstubAllGlobals();
});

it('reports a recognition session ending without text and allows retry', async () => {
  let recognition!: import('./useSpeechInput.js').BrowserSpeechRecognition;
  vi.stubGlobal(
    'SpeechRecognition',
    class {
      lang = '';
      continuous = false;
      interimResults = true;
      maxAlternatives = 1;
      onresult: import('./useSpeechInput.js').BrowserSpeechRecognition['onresult'] = null;
      onerror: import('./useSpeechInput.js').BrowserSpeechRecognition['onerror'] = null;
      onend: (() => void) | null = null;
      start = vi.fn();
      stop = vi.fn();
      abort = vi.fn();
      constructor() {
        recognition = this;
      }
    },
  );
  await write();
  await act(async () =>
    (container.querySelector('[aria-label="Dictate message"]') as HTMLButtonElement).click(),
  );
  await act(async () => recognition.onend?.());
  expect(container.textContent).toContain('Dictation ended without recognizing speech');
  expect(container.querySelector('textarea')!.value).toBe('add buy bread');
  await act(async () =>
    (container.querySelector('[aria-label="Dictate message"]') as HTMLButtonElement).click(),
  );
  await act(async () => recognition.onresult?.({ results: [[{ transcript: 'to Shopping' }]] }));
  await act(async () => recognition.onend?.());
  expect(container.querySelector('textarea')!.value).toBe('add buy bread to Shopping');
  expect(container.textContent).not.toContain('Dictation ended without recognizing speech');
  expect(execute).not.toHaveBeenCalled();
});

it('keeps typing available when speech recognition is unsupported', async () => {
  expect(
    (container.querySelector('[aria-label="Dictate message"]') as HTMLButtonElement).disabled,
  ).toBe(true);
  await write();
  expect(container.querySelector('textarea')!.value).toBe('add buy bread');
});

it('handles denied microphone permission and cancels recognition on unmount', async () => {
  let recognition!: import('./useSpeechInput.js').BrowserSpeechRecognition;
  const abort = vi.fn();
  vi.stubGlobal(
    'webkitSpeechRecognition',
    class {
      lang = '';
      continuous = false;
      interimResults = false;
      maxAlternatives = 1;
      onresult: import('./useSpeechInput.js').BrowserSpeechRecognition['onresult'] = null;
      onerror: import('./useSpeechInput.js').BrowserSpeechRecognition['onerror'] = null;
      onend: (() => void) | null = null;
      start = vi.fn();
      stop = vi.fn();
      abort = abort;
      constructor() {
        recognition = this;
      }
    },
  );
  await write();
  await act(async () =>
    (container.querySelector('[aria-label="Dictate message"]') as HTMLButtonElement).click(),
  );
  await act(async () => recognition.onerror?.({ error: 'not-allowed' }));
  expect(container.textContent).toContain('Microphone access was denied');
  expect(container.querySelector('textarea')!.value).toBe('add buy bread');
  expect(abort).toHaveBeenCalledOnce();
  await act(async () =>
    (container.querySelector('[aria-label="Dictate message"]') as HTMLButtonElement).click(),
  );
  await act(async () => root.render(<div />));
  expect(abort).toHaveBeenCalledTimes(2);
  expect(recognition.onresult).toBeNull();
  expect(execute).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it('reads answers only when enabled, using the selected language, and cancels on disable', async () => {
  const speak = vi.fn();
  const cancel = vi.fn();
  vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [] });
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      lang = '';
      constructor(readonly text: string) {}
    },
  );
  execute.mockResolvedValue({
    ok: true,
    value: { status: 'answered', message: 'You can create lists.' },
  });
  await write();
  await submit();
  expect(speak).not.toHaveBeenCalled();
  await act(async () => {
    const language = container.querySelector('select')!;
    language.value = 'es-ES';
    language.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () =>
    (container.querySelector('[aria-label="Read responses aloud"]') as HTMLButtonElement).click(),
  );
  expect(speak).toHaveBeenLastCalledWith(
    expect.objectContaining({ text: 'You can create lists.', lang: 'es-ES' }),
  );
  await write();
  await submit();
  expect(speak).toHaveBeenCalledTimes(2);
  const spoken = speak.mock.calls[1]![0];
  await act(async () =>
    (container.querySelector('[aria-label="Turn off read aloud"]') as HTMLButtonElement).click(),
  );
  expect(cancel).toHaveBeenCalledTimes(2);
  await act(async () => spoken.onerror());
  expect(container.textContent).not.toContain('could not be read aloud');
  await write();
  await submit();
  expect(speak).toHaveBeenCalledTimes(2);
});

it('handles unavailable audio and cancels reading when unmounted', async () => {
  const speak = vi.fn();
  const cancel = vi.fn();
  vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [] });
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      lang = '';
      constructor(readonly text: string) {}
    },
  );
  execute.mockResolvedValue({
    ok: true,
    value: { status: 'answered', message: 'You can create lists.' },
  });
  await write();
  await submit();
  await act(async () =>
    (container.querySelector('[aria-label="Read responses aloud"]') as HTMLButtonElement).click(),
  );
  await act(async () => speak.mock.calls[0]![0].onerror());
  expect(container.textContent).toContain('could not be read aloud');
  await write();
  await submit();
  await act(async () => root.render(<div />));
  expect(cancel).toHaveBeenCalledOnce();
});

it('recalls the latest submitted message with ArrowUp in an empty draft', async () => {
  execute.mockResolvedValue({ ok: true, value: { status: 'executed', message: 'Item added.' } });
  await write();
  await submit();
  const input = container.querySelector('textarea')!;
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }),
    ),
  );
  expect(input.value).toBe('add buy bread');
  expect(execute).toHaveBeenCalledOnce();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      input,
      'unfinished draft',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }),
    ),
  );
  expect(input.value).toBe('unfinished draft');
});

it('sends the selected language with the message', async () => {
  execute.mockResolvedValue({
    ok: true,
    value: { status: 'answered', message: 'Podés crear listas.' },
  });
  await act(async () => {
    const language = container.querySelector('select')!;
    language.value = 'es-ES';
    language.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await write();
  await submit();
  expect(execute).toHaveBeenCalledWith({ text: 'add buy bread', language: 'es-ES' });
});

it.each([
  ['en-US', 'Google US English', 'en-US'],
  ['es-ES', 'Google español', 'es-ES'],
  ['es-ES', 'Google español de Estados Unidos', 'es-US'],
])('prefers an available Google voice for %s', async (language, name, voiceLanguage) => {
  const speak = vi.fn();
  const google = { name, lang: voiceLanguage };
  const voices = [
    { name: 'Generic default', lang: language, default: true },
    { name: 'Google français', lang: 'fr-FR' },
    { name: 'Google UK English', lang: 'en-GB' },
    google,
  ];
  const getVoices = vi.fn(() => [] as typeof voices);
  vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn(), getVoices });
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      lang = '';
      voice = null;
      constructor(readonly text: string) {}
    },
  );
  await act(async () => {
    const select = container.querySelector('select')!;
    select.value = language;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  execute.mockResolvedValue({ ok: true, value: { status: 'answered', message: 'Hello' } });
  await write();
  await submit();
  await act(async () =>
    (container.querySelector('[aria-label="Read responses aloud"]') as HTMLButtonElement).click(),
  );
  expect(speak.mock.calls[0]![0].voice).toBeNull();
  // Voices become available after the first reply; the next read must discover them.
  getVoices.mockReturnValue(voices);
  await write();
  await submit();
  expect(speak.mock.calls[1]![0].voice).toBe(google);
  expect(speak.mock.calls[1]![0].lang).toBe(language);
});

it('keeps the browser fallback when Google voices only cover other languages', async () => {
  const speak = vi.fn();
  vi.stubGlobal('speechSynthesis', {
    speak,
    cancel: vi.fn(),
    getVoices: () => [{ name: 'Google español', lang: 'es-ES' }],
  });
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      lang = '';
      voice = null;
      constructor(readonly text: string) {}
    },
  );
  execute.mockResolvedValue({ ok: true, value: { status: 'answered', message: 'Hello' } });
  await write();
  await submit();
  await act(async () =>
    (container.querySelector('[aria-label="Read responses aloud"]') as HTMLButtonElement).click(),
  );
  expect(speak.mock.calls[0]![0].voice).toBeNull();
  expect(speak.mock.calls[0]![0].lang).toBe('en-US');
});

const finishDictation = async (outcome = 'recognized') => {
  let recognition!: import('./useSpeechInput.js').BrowserSpeechRecognition;
  vi.stubGlobal(
    'SpeechRecognition',
    class {
      lang = '';
      continuous = false;
      interimResults = true;
      maxAlternatives = 1;
      onresult: import('./useSpeechInput.js').BrowserSpeechRecognition['onresult'] = null;
      onerror: import('./useSpeechInput.js').BrowserSpeechRecognition['onerror'] = null;
      onend: (() => void) | null = null;
      start = vi.fn();
      stop = vi.fn();
      abort = vi.fn();
      constructor() {
        recognition = this;
      }
    },
  );
  await write();
  await act(async () =>
    (container.querySelector('[aria-label="Dictate message"]') as HTMLButtonElement).click(),
  );
  if (outcome !== 'empty')
    await act(async () => recognition.onresult?.({ results: [[{ transcript: 'to Shopping' }]] }));
  if (outcome === 'aborted' || outcome === 'network')
    await act(async () => recognition.onerror?.({ error: outcome }));
  await act(async () => recognition.onend?.());
};

it('counts down after dictation then sends the recognized draft exactly once', async () => {
  vi.useFakeTimers();
  try {
    execute.mockResolvedValue({ ok: true, value: { status: 'executed', message: 'Added.' } });
    await finishDictation();
    expect(document.activeElement).toBe(container.querySelector('textarea'));
    expect(
      container.querySelector('[aria-label="Send message"] span[aria-hidden]')!.textContent,
    ).toBe('3');
    await act(async () => vi.advanceTimersByTime(1000));
    expect(
      container.querySelector('[aria-label="Send message"] span[aria-hidden]')!.textContent,
    ).toBe('2');
    await act(async () => vi.advanceTimersByTime(1000));
    expect(
      container.querySelector('[aria-label="Send message"] span[aria-hidden]')!.textContent,
    ).toBe('1');
    expect(execute).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1000));
    expect(execute).toHaveBeenCalledExactlyOnceWith({
      text: 'add buy bread to Shopping',
      language: 'en-US',
    });
    await act(async () => vi.advanceTimersByTime(5000));
    expect(execute).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['ArrowLeft', 'Escape', 'Shift', 'Enter'])(
  'cancels automatic send on %s in the input',
  async key => {
    vi.useFakeTimers();
    try {
      await finishDictation();
      await act(async () =>
        container.querySelector('textarea')!.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            metaKey: key === 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      await act(async () => vi.advanceTimersByTime(4000));
      expect(execute).not.toHaveBeenCalled();
      expect(container.querySelector('textarea')!.value).toBe('add buy bread to Shopping');
      expect(container.querySelector('.command-chat-countdown')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(['cancel', 'edit', 'unmount', 'send'])('stops the dictation timer on %s', async action => {
  vi.useFakeTimers();
  try {
    execute.mockResolvedValue({ ok: true, value: { status: 'executed', message: 'Added.' } });
    await finishDictation();
    if (action === 'cancel')
      await act(async () =>
        (container.querySelector('.command-chat-cancel') as HTMLButtonElement).click(),
      );
    if (action === 'edit') await write();
    if (action === 'unmount') await act(async () => root.render(<div />));
    if (action === 'send') await submit();
    await act(async () => vi.advanceTimersByTime(4000));
    expect(execute).toHaveBeenCalledTimes(action === 'send' ? 1 : 0);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['empty', 'aborted', 'network'])('never auto-sends after %s recognition', async outcome => {
  vi.useFakeTimers();
  try {
    await finishDictation(outcome);
    await act(async () => vi.advanceTimersByTime(4000));
    expect(execute).not.toHaveBeenCalled();
    expect(container.querySelector('.command-chat-countdown')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
