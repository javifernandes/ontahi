import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';
import { preview } from 'vite';

const profile = await mkdtemp(join(tmpdir(), 'ontahi-journal-opfs-'));
const root = fileURLToPath(new URL('../', import.meta.url));
let server;
let browser;
try {
  server = await preview({ root, configFile: false, preview: { host: '127.0.0.1', port: 0 } });
  const { port } = server.httpServer.address();
  const indexedDb = process.argv.includes('--indexed-db');
  const shared = process.argv.includes('--shared-worker');
  const placement = process.argv.includes('--placement');
  if (placement) assert.ok(indexedDb && shared);
  const params = new URLSearchParams();
  if (!indexedDb) params.set('storage', 'sqlite');
  if (shared) params.set('transport', 'shared-worker');
  if (placement) params.set('placement', '1');
  const url = `http://127.0.0.1:${port}/?${params}`;
  const openTab = async (page, address = url) => {
    // Keep the test independent of a date rollover between the two browser sessions.
    await page.clock.setFixedTime(new Date('2026-12-12T12:00:00Z'));
    await page.goto(address);
    await page.locator('#journal').waitFor({ state: 'visible' });
    return page;
  };
  const open = async address => {
    browser = await chromium.launchPersistentContext(profile, { headless: true });
    return openTab(browser.pages()[0] ?? (await browser.newPage()), address);
  };
  const add = async (page, text, index) => {
    await page.locator('#gratitude').fill(text);
    await page.locator('#form button').click();
    await page.locator('#entries li').nth(index).filter({ hasText: text }).waitFor();
  };
  const first = 'Una llamada';
  const second = 'Una caminata';
  const items = page => page.locator('#entries > li');
  const texts = page => page.locator('#entries > li > p').allTextContents();
  const tag = async (page, index, label) => {
    const item = items(page).nth(index);
    await item.getByLabel('Crear o reutilizar una etiqueta').fill(label);
    await item.getByRole('button', { name: 'Agregar etiqueta' }).click();
    await item.getByRole('button', { name: 'Quitar etiqueta Amigos' }).waitFor();
  };
  const close = async page => {
    await page.close();
    await browser.close();
    browser = undefined;
  };
  const topologyOf = page => page.getByRole('region', { name: 'Runtime topology' });
  const connectionsOf = page =>
    topologyOf(page).getByRole('group', { name: 'Runtime connections' });
  const openTopology = async page => {
    await page.getByRole('button', { name: 'Open Ontahí Devtools', exact: true }).click();
    await page.getByRole('button', { name: 'Topology', exact: true }).click();
  };
  const initial = await open();
  if (placement) {
    await initial.addInitScript(() => {
      window.addEventListener('pagehide', event => event.stopImmediatePropagation(), {
        capture: true,
      });
    });
    await openTab(initial);
  }
  assert.equal(await items(initial).count(), 0);
  const activity = page => page.locator('#shared-activity');
  let runtime;
  let writer = initial;
  if (shared) {
    const peer = await openTab(await browser.newPage());
    await activity(initial).waitFor();
    await activity(peer).waitFor();
    runtime = await activity(initial).textContent();
    assert.match(runtime, /^Runtime compartido [a-f0-9]{8} · 0 en curso$/);
    assert.equal(await activity(peer).textContent(), runtime);

    if (placement) {
      await openTopology(peer);
      const diagram = connectionsOf(peer);
      await diagram.getByText('Browser tab', { exact: true }).nth(1).waitFor();
      assert.equal(await diagram.getByText('Browser tab', { exact: true }).count(), 2);
      assert.equal(await diagram.getByText('IndexedDB', { exact: true }).count(), 1);
      const peerMarker = diagram.getByText('This tab', { exact: true });
      const peerId = await peerMarker.locator('..').getAttribute('title');
      assert.match(peerId, /^browser-tab:/);
      await openTopology(initial);
      const initialMarker = connectionsOf(initial).getByText('This tab', { exact: true });
      const initialId = await initialMarker.locator('..').getAttribute('title');
      assert.match(initialId, /^browser-tab:/);
      assert.notEqual(initialId, peerId);
      await initial.getByRole('button', { name: 'Close Devtools' }).click();
      await diagram.getByRole('button', { name: 'journal-worker shared-worker' }).click();
      await topologyOf(peer)
        .getByRole('region', { name: 'Instances' })
        .getByText(/^shared-worker:/)
        .waitFor();
    }
    await add(initial, first, 0);
    await items(peer).first().filter({ hasText: first }).waitFor();
    await add(peer, 'Una nota desde la otra pestaña', 1);
    await items(initial).nth(1).filter({ hasText: 'Una nota desde la otra pestaña' }).waitFor();
    await initial.close();
    writer = peer;
    if (placement) {
      const refresh = topologyOf(peer).getByRole('button', { name: 'Refresh' });
      const tabs = connectionsOf(peer).getByText('Browser tab', { exact: true });
      const deadline = Date.now() + 5000;
      do {
        await refresh.click();
        await tabs.first().waitFor({ timeout: 3000 });
        if ((await tabs.count()) === 1) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (Date.now() < deadline);
      assert.equal(await tabs.count(), 1);
      await connectionsOf(peer).getByText('This tab', { exact: true }).waitFor();
      await peer.getByRole('button', { name: 'Close Devtools' }).click();
      const local = await openTab(await browser.newPage(), `http://127.0.0.1:${port}/?placement=1`);
      await openTopology(local);
      await connectionsOf(local)
        .getByRole('button', { name: 'journal-local browser-runtime' })
        .waitFor();
      await connectionsOf(local).getByText('in-process', { exact: true }).waitFor();
      await connectionsOf(local).getByText('IndexedDB', { exact: true }).waitFor();
      assert.equal(await connectionsOf(local).getByText('Browser tab', { exact: true }).count(), 1);
      await connectionsOf(local).getByText('This tab', { exact: true }).waitFor();
      await local.getByRole('button', { name: 'Close Devtools' }).click();
      await local.close();
    }
  } else {
    await add(initial, first, 0);
  }
  await add(writer, second, shared ? 2 : 1);
  if (shared) {
    await activity(writer).filter({ hasText: runtime }).waitFor();
  }
  if (placement) {
    await writer.getByRole('button', { name: 'Open Ontahí Devtools', exact: true }).click();
    await writer.getByRole('button', { name: /^Activity/ }).click();
    const traffic = writer.getByRole('region', { name: 'Runtime traffic' });
    await traffic
      .getByRole('button', { name: /Gratitude.write/ })
      .first()
      .click();
    const evidence = writer.getByRole('region', { name: 'Execution placement' });
    await evidence.getByText('Default → journal-worker').waitFor();
    await evidence.getByText(/^Runtime shared-worker:/).waitFor();
    await evidence.getByText('Completed', { exact: true }).waitFor();
    await writer.getByRole('button', { name: 'Topology', exact: true }).click();
    const topology = writer.getByRole('region', { name: 'Runtime topology' });
    await topology.getByRole('button', { name: 'Targets', exact: true }).click();
    const targets = topology.getByRole('region', { name: 'Execution targets' });
    await targets
      .getByRole('button', { name: 'journal-worker 1 connected', pressed: true })
      .waitFor();
    const detail = topology.getByRole('region', { name: 'Selected target' });
    await detail.getByRole('heading', { name: 'journal-worker' }).waitFor();
    await detail
      .getByRole('region', { name: 'Instances' })
      .getByText(/^shared-worker:/)
      .waitFor();
    await detail
      .getByRole('region', { name: 'Placements' })
      .getByText('Gratitude.write', { exact: true })
      .waitFor();
    await writer.getByRole('button', { name: 'Close Devtools' }).click();
  }
  const secondIndex = shared ? 2 : 1;
  const expected = shared ? [first, 'Una nota desde la otra pestaña', second] : [first, second];
  const invalid = '㍿'.repeat(14);
  const firstTagInput = items(writer).first().getByLabel('Crear o reutilizar una etiqueta');
  await firstTagInput.fill(invalid);
  await items(writer).first().getByRole('button', { name: 'Agregar etiqueta' }).click();
  await writer.getByRole('alert').filter({ hasText: 'entre 1 y 40' }).waitFor();
  assert.equal(await firstTagInput.inputValue(), invalid);
  await tag(writer, 0, 'Amigos');
  assert.equal(await firstTagInput.inputValue(), '');
  await tag(writer, secondIndex, 'amigos');
  await close(writer);

  const reopened = await open();
  assert.deepEqual(await texts(reopened), expected);
  assert.equal(await reopened.getByRole('button', { name: 'Quitar etiqueta Amigos' }).count(), 2);
  await items(reopened).nth(0).getByRole('button', { name: 'Quitar etiqueta Amigos' }).click();
  await items(reopened)
    .nth(0)
    .getByRole('button', { name: 'Quitar etiqueta Amigos' })
    .waitFor({ state: 'detached' });
  await reopened.getByLabel('Filtrar por etiqueta').selectOption({ label: 'Amigos' });
  await items(reopened).first().filter({ hasText: second }).waitFor();
  assert.deepEqual(await texts(reopened), [second]);
  await close(reopened);

  const verified = await open();
  assert.deepEqual(await texts(verified), expected);
  assert.equal(
    await items(verified).nth(0).getByRole('button', { name: 'Quitar etiqueta Amigos' }).count(),
    0,
  );
  assert.equal(
    await items(verified)
      .nth(secondIndex)
      .getByRole('button', { name: 'Quitar etiqueta Amigos' })
      .count(),
    1,
  );
  await verified.getByLabel('Filtrar por etiqueta').selectOption({ label: 'Amigos' });
  await items(verified).first().filter({ hasText: second }).waitFor();
  assert.deepEqual(await texts(verified), [second]);
  if (shared && !indexedDb) {
    await close(verified);
    const dedicated = await open(`http://127.0.0.1:${port}/?storage=sqlite`);
    assert.deepEqual(await texts(dedicated), expected);
    assert.equal(
      await dedicated.getByRole('button', { name: 'Quitar etiqueta Amigos' }).count(),
      1,
    );
  }
  if (process.argv.includes('--durable')) {
    assert.ok(indexedDb && shared, 'Durable summaries require IndexedDB and SharedWorker');
    const delayed = await openTab(await browser.newPage(), `${url}&delay=15000`);
    await delayed.getByRole('button', { name: 'Generar resumen' }).click();
    await activity(delayed).filter({ hasText: '1 en curso' }).waitFor();
    const taskRecords = (page, replay, legacy = false) =>
      page.evaluate(
        ({ pending, legacy }) =>
          new Promise((resolve, reject) => {
            const open = legacy
              ? indexedDB.open('ontahi.gratitude-journal.tasks', 1)
              : indexedDB.open('ontahi.gratitude-journal.task-storage');
            open.onupgradeneeded = () => {
              if (legacy) open.result.createObjectStore('runs', { keyPath: 'id' });
            };
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const database = open.result;
              const transaction = database.transaction('runs', pending ? 'readwrite' : 'readonly');
              const store = transaction.objectStore('runs');
              const request = pending
                ? legacy
                  ? store.put(pending)
                  : store.put(pending, [pending.taskId, pending.runId])
                : store.getAll();
              transaction.onabort = () => {
                database.close();
                reject(transaction.error);
              };
              transaction.oncomplete = () => {
                database.close();
                resolve(request.result);
              };
            };
          }),
        { pending: replay, legacy },
      );
    const [before] = await taskRecords(delayed);
    const showSharedActivity = async page => {
      const openDevtools = page.getByRole('button', { name: 'Open Ontahí Devtools', exact: true });
      const activityView = page.getByRole('button', { name: /^Activity/ });
      await openDevtools.or(activityView).first().waitFor();
      if (await openDevtools.isVisible()) await openDevtools.click();
      await activityView.click();
      await page.getByRole('button', { name: 'Shared', exact: true }).click();
      return page.locator(`[data-execution-id="${before.runId}"]`);
    };
    assert.ok(['queued', 'running'].includes(before.status));
    await (await showSharedActivity(delayed)).getByText('running', { exact: true }).waitFor();
    await close(delayed);

    const recovered = await open();
    const summary = recovered.locator('#journal-summary p');
    await summary.filter({ hasText: 'Resumen · 3 gratitudes' }).waitFor();
    await activity(recovered).filter({ hasText: '0 en curso' }).waitFor();
    assert.equal(await summary.count(), 1);
    assert.equal(await summary.getAttribute('data-run-id'), before.runId);
    await (await showSharedActivity(recovered)).getByText('completed', { exact: true }).waitFor();
    assert.deepEqual(
      (await taskRecords(recovered)).map(({ runId, status }) => ({ runId, status })),
      [{ runId: before.runId, status: 'completed' }],
    );
    // Recreate the persisted state after a graph commit with a lost Task completion write.
    await taskRecords(recovered, { ...before, status: 'running' });
    await close(recovered);
    const again = await open();
    await again.waitForFunction(async id => {
      const open = indexedDB.open('ontahi.gratitude-journal.task-storage');
      return new Promise(resolve => {
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction('runs');
          const request = transaction.objectStore('runs').get(['JournalSummary.generate', id]);
          request.onsuccess = () => resolve(request.result?.status === 'completed');
          transaction.oncomplete = () => database.close();
        };
      });
    }, before.runId);
    assert.deepEqual(await again.locator('#journal-summary p').allTextContents(), [
      'Resumen · 3 gratitudes',
    ]);
    const invalidCheckpoint = {
      ...before.checkpoint,
      state: { ...before.checkpoint.state, entryCount: 'invalid count' },
    };
    await taskRecords(again, { ...before, checkpoint: invalidCheckpoint });
    await close(again);
    const failed = await open();
    await (await showSharedActivity(failed)).getByText('failed', { exact: true }).waitFor();
    await activity(failed).filter({ hasText: '0 en curso' }).waitFor();
    const [failedRun] = await taskRecords(failed);
    assert.equal(failedRun.runId, before.runId);
    assert.equal(failedRun.status, 'failed');
    assert.deepEqual(failedRun.checkpoint, invalidCheckpoint);

    const legacyRun = {
      id: 'legacy-summary',
      date: before.subject.id,
      status: 'running',
      checkpoint: before.checkpoint,
    };
    await taskRecords(failed, legacyRun, true);
    await close(failed);

    const migrated = await open();
    await migrated.locator('[data-run-id="legacy-summary"]').waitFor();
    assert.equal(await migrated.locator('#journal-summary p').count(), 2);
    const imported = (await taskRecords(migrated)).find(run => run.runId === legacyRun.id);
    assert.equal(imported?.subject.id, legacyRun.date);
    await close(migrated);
    const reopenedMigration = await open();
    assert.equal(await reopenedMigration.locator('[data-run-id="legacy-summary"]').count(), 1);
    console.log('The Journal recovered the original summary run and published one graph Entity.');
  }
  console.log(
    `${indexedDb ? 'IndexedDB' : 'SQLite OPFS'} retained reusable tags and unlinking across browser sessions.`,
  );
  if (shared)
    console.log(
      'Two tabs shared one runtime, observed writes both ways, and wrote after closing a tab.',
    );
} finally {
  await browser?.close();
  if (server) await server.close();
  await rm(profile, { recursive: true, force: true });
}
