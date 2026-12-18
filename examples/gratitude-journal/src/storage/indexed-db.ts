import { entity, field } from '@ontahi/core';
import { createIndexedDbStorage, type BrowserSnapshotStorage } from '@ontahi/runtime-browser';

const JournalEntry = entity('JournalEntry', {
  id: field.id(),
  date: field.string(),
  gratitudes: field.json<string[]>(),
});

const createJournalIndexedDbStorage = (): BrowserSnapshotStorage => {
  const storage = createIndexedDbStorage({ namespace: 'ontahi.gratitude-journal' });
  return {
    load: async entities => {
      const snapshot = await storage.load([...entities, { definition: JournalEntry }]);
      const { JournalEntry: legacy, ...dataset } = snapshot.dataset;
      const items = dataset.Gratitude ?? [];
      const existing = new Set(items.map(item => item.id));
      dataset.Gratitude = [
        ...items,
        ...(legacy ?? []).flatMap(entry =>
          (entry.gratitudes as string[]).flatMap((text, index) => {
            const id = `legacy:${entry.id}:${index}`;
            return existing.has(id) ? [] : [{ id, date: entry.date, position: index + 1, text }];
          }),
        ),
      ];
      return { ...snapshot, dataset };
    },
    save: storage.save,
  };
};

export const journalIndexedDb = { kind: 'indexeddb', open: createJournalIndexedDbStorage } as const;
