import { versions } from 'node:process';

import { createEntityRef, createRemoteDataGraphRuntime } from '@ontahi/core';
import { createRuntimeProtocolExchange } from '@ontahi/core/runtime/protocol';
import {
  connectMessagePort,
  createBrowserApplicationHost,
  createBrowserOperationClient,
  runBrowserEffect,
  serveMessagePort,
} from '@ontahi/runtime-browser';
import { sqliteDatabaseFromWasm } from '@ontahi/sqlite/data-graph';
import { expect, it, vi } from 'vitest';

import { Gratitude, gratitudeOperations, gratitudesOn } from '../entities/gratitude.js';
import { Tag, gratitudesTagged, tagOperations, tagsWithGratitudes } from '../entities/tag.js';
import { journalEntities } from '../storage/journal-model.js';
import { createSqliteJournalGraph } from '../storage/sqlite.js';

import { redactJournalPayload } from './activity.js';

type Mode = 'memory' | 'message-port' | 'sqlite-message-port';
const modes: Mode[] = ['memory', 'message-port'];
if (Number(versions.node.split('.')[0]) >= 22) modes.push('sqlite-message-port');

it.each(modes)('runs the same tag operations and relational filter through %s', async mode => {
  const sqlite =
    mode === 'sqlite-message-port'
      ? await import('@sqlite.org/sqlite-wasm').then(
          async ({ default: init }) => new (await init()).oo1.DB(':memory:'),
        )
      : undefined;
  const database = sqlite && sqliteDatabaseFromWasm(sqlite);
  const prepare = database && vi.spyOn(database, 'prepare');
  const host = await createBrowserApplicationHost({
    entities: journalEntities,
    ...(database ? { graphRuntime: createSqliteJournalGraph(database) } : {}),
    bind: ({ graph }) => ({ Gratitude: gratitudeOperations(graph), Tag: tagOperations(graph) }),
  });
  const channel = mode === 'memory' ? undefined : new MessageChannel();
  const stop = channel && serveMessagePort(channel.port1, host.dispatch);
  const client = channel && connectMessagePort(channel.port2);
  const transport = client?.transport ?? { request: host.dispatch };
  const invoke = createBrowserOperationClient(transport);
  const exchange = createRuntimeProtocolExchange({ transport });
  const graph = createRemoteDataGraphRuntime({
    transport: body => exchange({ family: 'graph.read', body }),
  });
  const date = '2026-12-11';
  const write = async (text: string, day = date) =>
    createEntityRef(
      Gratitude,
      (await invoke('Gratitude.write', { date: day, text })) as { id: string },
    );
  const add = (gratitude: Awaited<ReturnType<typeof write>>, label: string) =>
    invoke('Tag.add', { gratitude, label });

  try {
    const first = await write('Una llamada');
    const second = await write('Un almuerzo');
    await write('Una caminata');
    const yesterday = await write('Otro día', '2026-12-10');
    await add(first, 'Amigos');
    await add(first, 'AMIGOS');
    await add(second, 'amigos');
    await add(yesterday, 'Amigos');
    await add(first, 'Casa');
    await expect(add(first, ' ')).rejects.toThrow('entre 1 y 40');

    const tags = await runBrowserEffect(graph.run(tagsWithGratitudes(), undefined));
    expect(tags).toMatchObject([
      {
        label: 'Amigos',
        gratitudes: expect.arrayContaining([first.locator, second.locator, yesterday.locator]),
      },
      { label: 'Casa', gratitudes: [first.locator] },
    ]);
    const id = tags[0]!.id;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(redactJournalPayload({ id, label: 'Amigos', normalizedLabel: 'amigos' })).toEqual({
      id,
      label: '[privado]',
      normalizedLabel: '[privado]',
    });
    const filter = () => runBrowserEffect(graph.run(gratitudesTagged(date, id), undefined));
    prepare?.mockClear();
    expect((await filter()).map(item => item.id)).toEqual([first.locator.id, second.locator.id]);
    if (prepare) {
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(prepare.mock.calls[0]?.[0]).toMatch(/EXISTS\s*\(SELECT.*"gratitude_tags"/is);
    }
    await invoke('Tag.remove', { gratitude: first, tag: createEntityRef(Tag, { id }) });
    expect((await filter()).map(item => item.id)).toEqual([second.locator.id]);
  } finally {
    client?.close();
    stop?.();
    sqlite?.close();
  }
});

it.skipIf(Number(versions.node.split('.')[0]) < 22)(
  'imports legacy journal arrays without duplicating their entries',
  async () => {
    const { default: init } = await import('@sqlite.org/sqlite-wasm');
    const sqlite = new (await init()).oo1.DB(':memory:');
    const database = sqliteDatabaseFromWasm(sqlite);
    try {
      database.exec(`
      CREATE TABLE journal_entries (id TEXT PRIMARY KEY, date TEXT NOT NULL, gratitudes TEXT NOT NULL);
      INSERT INTO journal_entries VALUES ('2026-12-11', '2026-12-11', '["Una", "Dos"]');
    `);
      createSqliteJournalGraph(database);
      const reopened = createSqliteJournalGraph(database);
      expect(await runBrowserEffect(reopened.run(gratitudesOn('2026-12-11'), undefined))).toEqual([
        { id: 'legacy:2026-12-11:0', date: '2026-12-11', position: 1, text: 'Una' },
        { id: 'legacy:2026-12-11:1', date: '2026-12-11', position: 2, text: 'Dos' },
      ]);
    } finally {
      sqlite.close();
    }
  },
);
