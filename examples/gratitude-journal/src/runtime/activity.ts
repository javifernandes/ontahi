import type { JsonValue } from '@ontahi/core/value/json';
import { isRecord } from '@ontahi/core/value/object';

export const sqliteEntityWorkerName = 'gratitude-journal-sqlite-entities';
export const sqliteEntitySummaryChannel = 'ontahi.gratitude-journal.sqlite-entities.summaries';

export const sqliteSharedWorkerName = 'gratitude-journal-sqlite';

export const journalActivityChannel = (sqlite: boolean) =>
  sqlite ? 'ontahi.gratitude-journal.sqlite.activity' : 'ontahi.gratitude-journal.activity';

export const redactJournalPayload = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(redactJournalPayload);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === 'text' || key === 'label' || key === 'normalizedLabel' || key === 'gratitudes'
        ? '[privado]'
        : redactJournalPayload(item),
    ]),
  );
};

export const journalDiagnosticInput = (input?: JsonValue): JsonValue => {
  if (!isRecord(input)) return {};
  const { date, gratitude, text, label } = input;
  const ref = isRecord(gratitude) ? gratitude : undefined;
  const locator = ref?.locator;
  const id = isRecord(locator) ? locator.id : undefined;
  return {
    ...(typeof date === 'string' ? { date } : {}),
    ...(typeof id === 'string' ? { gratitude: { locator: { id } } } : {}),
    ...(text !== undefined ? { text: '[privado]' } : {}),
    ...(label !== undefined ? { label: '[privado]' } : {}),
  };
};
export type JournalActivity = {
  readonly runtimeId: string;
  readonly active: number;
  readonly revision: number;
};
