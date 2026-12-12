import { versions } from 'node:process';

import { createEntityRef, createInMemoryDataGraphRuntime, toGraphReadRequest } from '@ontahi/core';
import { createRuntimeProtocolExchange } from '@ontahi/core/runtime/protocol';
import {
  defineDomainOperationsForEntity,
  runServerDomainOperationRaw,
} from '@ontahi/core/runtime/server';
import {
  createBrowserApplicationHost,
  createBrowserOperationClient,
  connectMessagePort,
  serveMessagePort,
  runBrowserEffect,
} from '@ontahi/runtime-browser';
import { sqliteDatabaseFromWasm } from '@ontahi/sqlite/data-graph';
import { expect, it } from 'vitest';

import { entryOn, JournalEntry, journalOperations } from '../entities/journal-entry.js';

import { createSqliteJournalGraph } from '../storage/sqlite.js';

const modes = ['in-process', 'message-port'] as (
  | 'in-process'
  | 'message-port'
  | 'sqlite-message-port'
)[];
if (Number(versions.node.split('.')[0]) >= 22) modes.push('sqlite-message-port');

it.each(modes)(
  'runs the same journal declarations in Node and through the browser %s transport',
  async mode => {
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
    const sqlite =
      mode === 'sqlite-message-port'
        ? await import('@sqlite.org/sqlite-wasm').then(
            async ({ default: init }) => new (await init()).oo1.DB(':memory:'),
          )
        : undefined;
    const browser = await createBrowserApplicationHost({
      entities: [{ definition: JournalEntry }],
      ...(sqlite ? { graphRuntime: createSqliteJournalGraph(sqliteDatabaseFromWasm(sqlite)) } : {}),
      bind: ({ graph }) => ({ JournalEntry: journalOperations(graph) }),
    });
    const channel = mode !== 'in-process' ? new MessageChannel() : undefined;
    const stop = channel && serveMessagePort(channel.port1, browser.dispatch);
    const client = channel && connectMessagePort(channel.port2);
    const transport = client?.transport ?? { request: browser.dispatch };
    const invoke = createBrowserOperationClient(transport);
    try {
      const first = { date, text: 'Una llamada de una amiga' };
      const second = { entry: ref, text: 'Un almuerzo sin apuro' };
      expect((await runServerDomainOperationRaw(node.writeEntry, first)).success).toBe(true);
      await invoke('JournalEntry.writeEntry', first);
      await expect(invoke('JournalEntry.writeEntry', first)).rejects.toThrow('already exists');
      expect((await runServerDomainOperationRaw(node.appendGratitude, second)).success).toBe(true);
      await invoke('JournalEntry.appendGratitude', second);
      const stored = { id: date, date, gratitudes: [first.text, second.text] };
      await expect(runBrowserEffect(graph.get(entryOn(date), undefined))).resolves.toEqual(stored);
      await expect(
        createRuntimeProtocolExchange({ transport })({
          family: 'graph.read',
          body: toGraphReadRequest(entryOn(date), 'get'),
        }),
      ).resolves.toEqual({ kind: 'graph-read-result', value: stored });
    } finally {
      client?.close();
      stop?.();
      sqlite?.close();
    }
  },
);
