import type { JsonValue } from '@ontahi/core/value/json';
import { isRecord } from '@ontahi/core/value/object';
import { createBrowserApplicationHost, createIndexedDbPersistence } from '@ontahi/runtime-browser';

import { JournalEntry, journalOperations } from './entities/journal-entry.js';

export const createJournalHost = (
  graphRuntime?: Parameters<typeof createBrowserApplicationHost>[0]['graphRuntime'],
) =>
  createBrowserApplicationHost({
    entities: [{ definition: JournalEntry }],
    ...(graphRuntime
      ? { graphRuntime }
      : { storage: createIndexedDbPersistence({ namespace: 'ontahi.gratitude-journal' }) }),
    bind: ({ graph }) => ({ JournalEntry: journalOperations(graph) }),
  });

export const journalActivityChannel = 'ontahi.gratitude-journal.activity';

export const redactJournalPayload = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(redactJournalPayload);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === 'text' || key === 'gratitudes' ? '[privado]' : redactJournalPayload(item),
    ]),
  );
};

export const journalDiagnosticInput = (input?: JsonValue): JsonValue => {
  if (!isRecord(input)) return {};
  const { date, entry, text } = input;
  const ref = isRecord(entry) ? entry : undefined;
  const locator = ref?.locator;
  const id = isRecord(locator) ? locator.id : undefined;
  return {
    ...(typeof date === 'string' ? { date } : {}),
    ...(typeof id === 'string' ? { entry: { locator: { id } } } : {}),
    ...(text !== undefined ? { text: '[privado]' } : {}),
  };
};
export type JournalActivity = {
  readonly runtimeId: string;
  readonly active: number;
  readonly revision: number;
};
