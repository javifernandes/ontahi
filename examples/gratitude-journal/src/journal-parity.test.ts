import { createEntityRef, createInMemoryDataGraphRuntime } from '@ontahi/core';
import {
  defineDomainOperationsForEntity,
  runServerDomainOperationRaw,
} from '@ontahi/core/runtime/server';
import {
  createBrowserApplication,
  createBrowserOperationClient,
  runBrowserEffect,
} from '@ontahi/runtime-browser';
import { expect, it } from 'vitest';

import { entryOn, JournalEntry, journalOperations } from './entities/journal-entry.js';

it('runs the same journal declarations in Node and in the browser host', async () => {
  const date = '2026-12-11';
  const ref = createEntityRef(JournalEntry, { id: date });
  const graph = createInMemoryDataGraphRuntime({ dataset: {}, entities: [JournalEntry] });
  // Node's default ref resolver needs the same graph binding as its writes.
  const { createDataGraphArchitectureAdapter } = await import('@ontahi/core/runtime/server');
  const architecture = createDataGraphArchitectureAdapter<
    unknown,
    unknown,
    undefined,
    undefined,
    typeof graph
  >({ createRuntime: () => graph });
  const operations = journalOperations(graph);
  const node = defineDomainOperationsForEntity(
    JournalEntry,
    {
      writeEntry: { ...operations.writeEntry, concerns: [architecture.withRuntime()] },
      appendGratitude: { ...operations.appendGratitude, concerns: [architecture.withRuntime()] },
    },
    { exposure: 'server-only', layer: 'journal-parity' },
  );
  const browser = await createBrowserApplication({
    entities: [{ definition: JournalEntry }],
    bind: ({ graph }) => ({ JournalEntry: journalOperations(graph) }),
  });
  const invoke = createBrowserOperationClient(browser.transport);
  const first = { date, text: 'Una llamada de una amiga' };
  const second = { entry: ref, text: 'Un almuerzo sin apuro' };
  expect((await runServerDomainOperationRaw(node.writeEntry, first)).success).toBe(true);
  await invoke('JournalEntry.writeEntry', first);
  await expect(invoke('JournalEntry.writeEntry', first)).rejects.toThrow('already exists');
  expect((await runServerDomainOperationRaw(node.appendGratitude, second)).success).toBe(true);
  await invoke('JournalEntry.appendGratitude', second);
  const stored = { id: date, date, gratitudes: [first.text, second.text] };
  await expect(runBrowserEffect(graph.get(entryOn(date), undefined))).resolves.toEqual(stored);
  await expect(browser.read(entryOn(date), undefined)).resolves.toEqual(stored);
});
