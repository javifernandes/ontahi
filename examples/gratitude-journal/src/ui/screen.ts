import { createLocalJournalRuntime } from '../runtime/client.js';

import { renderTagControls } from './tags.js';

export const mount = async () => {
  const {
    read,
    durableSummaries,
    summaries,
    tags,
    execute,
    transport,
    runtimeActivityTransport,
    runtimeTopologyTransport,
    consoleEntities,
    onSharedActivity,
    onSummariesChanged,
    onJournalChanged,
  } = await createLocalJournalRuntime();
  const form = document.querySelector<HTMLFormElement>('#form')!;
  const input = document.querySelector<HTMLTextAreaElement>('#gratitude')!;
  const button = form.querySelector('button')!;
  const dateLabel = document.querySelector<HTMLTimeElement>('#date')!;
  const entries = document.querySelector<HTMLOListElement>('#entries')!;
  const empty = document.querySelector<HTMLElement>('#empty')!;
  const error = document.querySelector<HTMLElement>('#error')!;
  const filter = document.querySelector<HTMLSelectElement>('#tag-filter')!;
  const knownTags = document.querySelector<HTMLDataListElement>('#known-tags')!;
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

  const summaryButton = document.createElement('button');
  const summaryResult = document.createElement('output');
  if (durableSummaries) {
    summaryButton.type = 'button';
    summaryButton.textContent = 'Generar resumen';
    summaryResult.id = 'journal-summary';
    summaryResult.setAttribute('aria-live', 'polite');
    form.after(summaryButton, summaryResult);
    summaryButton.addEventListener('click', async () => {
      summaryButton.disabled = true;
      error.hidden = true;
      try {
        await execute('JournalSummary.generate', { date: today() });
      } catch (cause) {
        error.textContent = 'No se pudo iniciar el resumen.';
        error.hidden = false;
        console.error(cause);
      } finally {
        summaryButton.disabled = false;
      }
    });
  }

  const changeTag = async (
    control: HTMLButtonElement,
    operation: string,
    value: object,
    onSaved?: () => void,
  ) => {
    control.disabled = true;
    error.hidden = true;
    try {
      await execute(operation, value);
      onSaved?.();
      await refresh();
    } catch (cause) {
      error.textContent =
        cause instanceof Error ? cause.message : 'No se pudo guardar la etiqueta.';
      error.hidden = false;
    } finally {
      control.disabled = false;
    }
  };

  let summaryRevision = 0;
  const refreshSummaries = async (date = today()) => {
    if (!durableSummaries) return;
    const revision = ++summaryRevision;
    const savedSummaries = await summaries(date);
    if (revision !== summaryRevision) return;
    summaryResult.replaceChildren(
      ...savedSummaries.map(summary => {
        const item = document.createElement('p');
        item.textContent = `Resumen · ${summary.entryCount} gratitudes`;
        item.dataset.runId = summary.id;
        return item;
      }),
    );
  };
  let refreshRevision = 0;
  const refresh = async () => {
    const revision = ++refreshRevision;
    const date = today();
    const tagId = filter.value;
    const [items, availableTags] = await Promise.all([
      read(date, tagId || undefined),
      tags(),
      refreshSummaries(date),
    ]);
    if (revision !== refreshRevision) return;
    const drafts = new Map(
      Array.from(entries.querySelectorAll('input'), field => [field.id, field.value]),
    );
    knownTags.replaceChildren(...availableTags.map(tag => new Option(tag.label, tag.label)));
    filter.replaceChildren(
      new Option('Todas', ''),
      ...availableTags.map(tag => new Option(tag.label, tag.id)),
    );
    filter.value = tagId;
    entries.replaceChildren(
      ...items.map(gratitude => {
        const item = document.createElement('li');
        const text = document.createElement('p');
        text.textContent = gratitude.text;
        const linkedTags = availableTags.filter(tag =>
          tag.gratitudes.some(member => member.id === gratitude.id),
        );
        item.append(
          text,
          ...renderTagControls({
            id: gratitude.id,
            tags: linkedTags,
            draft: drafts.get(`tag-${gratitude.id}`),
            change: changeTag,
          }),
        );
        return item;
      }),
    );
    empty.hidden = items.length > 0;
    empty.textContent = tagId
      ? 'No hay gratitudes con esta etiqueta.'
      : 'Todavía no guardaste ninguna.';
  };
  filter.addEventListener('change', () => {
    void refresh().catch(cause => console.error('No se pudo filtrar el diario.', cause));
  });

  let midnightTimer: number | undefined;
  const scheduleMidnight = () => {
    globalThis.clearTimeout(midnightTimer);
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    midnightTimer = window.setTimeout(refreshAtDayBoundary, midnight.getTime() - now.getTime());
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
      await execute('Gratitude.write', { date: today(), text });
      filter.value = '';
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

  onJournalChanged?.(() => {
    void refresh().catch(cause => console.error('No se pudo actualizar el diario.', cause));
  });
  await refresh();
  onSummariesChanged?.(() => {
    void refreshSummaries().catch(cause =>
      console.error('No se pudo actualizar el resumen.', cause),
    );
  });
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
      mountDevtools({
        transport,
        runtimeActivityTransport,
        runtimeTopologyTransport,
        entities: consoleEntities,
        refresh,
      }),
    )
    .catch(error => console.error('No se pudo abrir Ontahí Devtools.', error));
};
