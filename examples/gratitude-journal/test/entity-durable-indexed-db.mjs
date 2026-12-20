import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';
import { preview } from 'vite';

const readRun = page =>
  page.evaluate(async () => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('ontahi.gratitude-journal.entities');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const request = database
          .transaction('entity-graph')
          .objectStore('entity-graph')
          .get('snapshot');
        request.onsuccess = () =>
          resolve(
            request.result?.dataset.OntahiTaskExecution?.find(
              row => row.source.taskId === 'JournalSummary.generate',
            )?.source,
          );
        request.onerror = () => reject(request.error);
      });
    } finally {
      database.close();
    }
  });

const waitForRun = async (page, status) => {
  const deadline = Date.now() + 10_000;
  let run = await readRun(page);
  while (run?.status !== status && Date.now() < deadline) {
    await setTimeout(30);
    run = await readRun(page);
  }
  assert.equal(run?.status, status);
  return run;
};

test('the Journal resumes its Entity-backed Durable Operation after closing the initiating tab', async () => {
  const server = await preview({
    root: fileURLToPath(new URL('../', import.meta.url)),
    configFile: false,
    preview: { host: '127.0.0.1', port: 0 },
  });
  try {
    const browser = await chromium.launch();
    try {
      const { port } = server.httpServer.address();
      const context = await browser.newContext();
      const first = await context.newPage();
      const second = await context.newPage();
      const start = new Date('2026-12-12T12:00:00.000Z').getTime();
      const open = async (page, now) => {
        await page.clock.setFixedTime(now);
        await page.goto(`http://127.0.0.1:${port}/?storage=indexeddb-entities&delay=1000`);
        await page.locator('#journal').waitFor({ state: 'visible' });
      };
      const write = async (page, text) => {
        await page.locator('#gratitude').fill(text);
        await page.locator('#form button').click();
        await page.locator('#entries li').filter({ hasText: text }).waitFor();
      };

      await open(first, start);
      await write(first, 'Una llamada');
      await first.getByRole('button', { name: 'Generar resumen' }).click();
      const waiting = await waitForRun(first, 'waiting');
      assert.deepEqual(waiting.checkpoint.state, { step: 'publish', entryCount: 1 });
      assert.equal(waiting.checkpoint.timer.dueAtMs, start + 1_000);
      await open(second, waiting.checkpoint.timer.dueAtMs - 1);
      await second.locator('#entries li').filter({ hasText: 'Una llamada' }).waitFor();
      await first.close();

      await write(second, 'Una caminata');
      assert.equal((await readRun(second)).status, 'waiting');
      assert.equal(await second.locator('#journal-summary p').count(), 0);

      const focusedTag = second
        .locator('#entries li')
        .first()
        .getByLabel('Crear o reutilizar una etiqueta');
      await focusedTag.fill('Amigos');
      await focusedTag.evaluate(input => input.setSelectionRange(1, 4));
      await second.clock.setFixedTime(waiting.checkpoint.timer.dueAtMs);
      const summary = second.locator('#journal-summary p');
      await summary.filter({ hasText: 'Resumen · 1 gratitudes' }).waitFor();
      const completed = await waitForRun(second, 'completed');
      assert.equal(await summary.count(), 1);
      assert.equal(await summary.getAttribute('data-run-id'), waiting.runId);
      assert.equal(completed.taskId, waiting.taskId);
      assert.equal(completed.runId, waiting.runId);
      assert.equal(completed.checkpoint, undefined);
      assert.equal(completed.result, 1);
      assert.deepEqual(
        await focusedTag.evaluate(input => [
          input === document.activeElement,
          input.value,
          input.selectionStart,
          input.selectionEnd,
        ]),
        [true, 'Amigos', 1, 4],
      );

      await second.reload();
      await summary.filter({ hasText: 'Resumen · 1 gratitudes' }).waitFor();
      assert.equal(await summary.count(), 1);
      assert.equal(await summary.getAttribute('data-run-id'), waiting.runId);
    } finally {
      await browser.close();
    }
  } finally {
    await new Promise(resolve => server.httpServer.close(resolve));
  }
});
