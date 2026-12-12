import { createEntityRef } from '@ontahi/core';

import { JournalEntry } from './entities/journal-entry.js';
import { createLocalJournalRuntime } from './local-runtime.js';

export const mount = async () => {
  const { read, execute, transport, runtimeActivityTransport, consoleEntities, onSharedActivity } =
    await createLocalJournalRuntime();
  const form = document.querySelector<HTMLFormElement>('#form')!;
  const input = document.querySelector<HTMLTextAreaElement>('#gratitude')!;
  const button = form.querySelector('button')!;
  const dateLabel = document.querySelector<HTMLTimeElement>('#date')!;
  const entries = document.querySelector<HTMLOListElement>('#entries')!;
  const empty = document.querySelector<HTMLElement>('#empty')!;
  const error = document.querySelector<HTMLElement>('#error')!;
  const today = () => {
    const now = new Date();
    const date = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');
    dateLabel.dateTime = date;
    dateLabel.textContent = new Intl.DateTimeFormat('es-AR', { dateStyle: 'full' }).format(now);
    return date;
  };

  let refreshRevision = 0;
  const refresh = async () => {
    const revision = ++refreshRevision;
    const entry = await read(today());
    if (revision !== refreshRevision) return;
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

  let midnightTimer: number | undefined;
  const scheduleMidnight = () => {
    globalThis.clearTimeout(midnightTimer);
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    midnightTimer = globalThis.setTimeout(refreshAtDayBoundary, midnight.getTime() - now.getTime());
  };
  const refreshAtDayBoundary = () => {
    scheduleMidnight();
    if (document.visibilityState === 'visible')
      void refresh().catch(cause => console.error('No se pudo actualizar el diario.', cause));
  };

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    input.readOnly = true;
    error.hidden = true;
    const text = input.value;
    try {
      const date = today();
      const entry = await read(date);
      if (entry)
        await execute('JournalEntry.appendGratitude', {
          entry: createEntityRef(JournalEntry, { id: date }),
          text,
        });
      else await execute('JournalEntry.writeEntry', { date, text });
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
  const activity = document.querySelector<HTMLElement>('#shared-activity')!;
  let revision: number | undefined;
  onSharedActivity?.(snapshot => {
    activity.hidden = false;
    activity.textContent = `Runtime compartido ${snapshot.runtimeId.slice(0, 8)} · ${snapshot.active} en curso`;
    if (revision !== snapshot.revision)
      void refresh().catch(cause => console.error('No se pudo actualizar el diario.', cause));
    revision = snapshot.revision;
  });
  scheduleMidnight();
  document.addEventListener('visibilitychange', refreshAtDayBoundary);
  window.addEventListener('pageshow', refreshAtDayBoundary);
  window.addEventListener('pagehide', () => globalThis.clearTimeout(midnightTimer));
  document.querySelector<HTMLElement>('#journal')!.hidden = false;

  void import('./devtools.js')
    .then(({ mountDevtools }) =>
      mountDevtools({ transport, runtimeActivityTransport, entities: consoleEntities, refresh }),
    )
    .catch(error => console.error('No se pudo abrir Ontahí Devtools.', error));
};
