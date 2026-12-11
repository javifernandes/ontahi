import { runBrowserEffect } from '@ontahi/runtime-browser';
import { createLocalJournalRuntime } from './local-runtime.js';

export const mount = async () => {
  const now = new Date();
  const date = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');

  const { read, ref, execute, transport, diagnostics, consoleEntities } =
    await createLocalJournalRuntime(date);
  const form = document.querySelector<HTMLFormElement>('#form')!;
  const input = document.querySelector<HTMLTextAreaElement>('#gratitude')!;
  const button = form.querySelector('button')!;
  const dateLabel = document.querySelector<HTMLTimeElement>('#date')!;
  const entries = document.querySelector<HTMLOListElement>('#entries')!;
  const empty = document.querySelector<HTMLElement>('#empty')!;
  const error = document.querySelector<HTMLElement>('#error')!;
  dateLabel.dateTime = date;
  dateLabel.textContent = new Intl.DateTimeFormat('es-AR', { dateStyle: 'full' }).format(now);

  const refresh = async () => {
    const entry = await runBrowserEffect(read());
    entries.replaceChildren(
      ...(entry?.gratitudes ?? []).map(text => {
        const item = document.createElement('li');
        item.textContent = text;
        return item;
      }),
    );
    empty.hidden = Boolean(entry?.gratitudes.length);
    return entry;
  };

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    input.readOnly = true;
    error.hidden = true;
    const text = input.value;
    try {
      const entry = await runBrowserEffect(read());
      if (entry) await execute('JournalEntry.appendGratitude', { entry: ref, text });
      else await execute('JournalEntry.writeEntry', { text });
      input.value = '';
      await refresh();
    } catch (cause) {
      error.textContent = text.trim()
        ? 'No se pudo guardar la gratitud. Probá de nuevo.'
        : 'Escribí algo que agradezcas antes de guardar.';
      error.hidden = false;
      console.error(cause);
    } finally {
      button.disabled = false;
      input.readOnly = false;
      input.focus();
    }
  });

  await refresh();
  document.querySelector<HTMLElement>('#journal')!.hidden = false;

  void import('./devtools.js')
    .then(({ mountDevtools }) =>
      mountDevtools({ transport, diagnostics, entities: consoleEntities, refresh }),
    )
    .catch(error => console.error('No se pudo abrir Ontahí Devtools.', error));
};
