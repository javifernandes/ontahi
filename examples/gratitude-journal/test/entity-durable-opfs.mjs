import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';
import { preview } from 'vite';

test('the Journal resumes the same SQLite WASM execution after Chromium closes', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'ontahi-journal-opfs-entities-'));
  let server;
  let browser;
  const browserErrors = [];
  try {
    server = await preview({
      root: fileURLToPath(new URL('../', import.meta.url)),
      configFile: false,
      preview: { host: '127.0.0.1', port: 0 },
    });
    const url = `http://127.0.0.1:${server.httpServer.address().port}/?storage=sqlite-entities`;
    const open = async page => {
      page.setDefaultTimeout(12_000);
      page.on('pageerror', error => browserErrors.push(error.message));
      page.on('console', message => {
        if (message.type() === 'error') browserErrors.push(message.text());
      });
      await page.clock.setFixedTime(new Date('2026-12-12T12:00:00Z'));
      await page.goto(url);
      await page.locator('#journal').waitFor({ state: 'visible' });
      return page;
    };
    const launch = async () => {
      browser = await chromium.launchPersistentContext(profile);
      return open(browser.pages()[0] ?? (await browser.newPage()));
    };
    const write = async (page, text) => {
      await page.locator('#gratitude').fill(text);
      await page.locator('#form button').click();
      await page.locator('#entries li').filter({ hasText: text }).waitFor();
    };
    const showActivity = async page => {
      const openDevtools = page.getByRole('button', { name: 'Open Ontahí Devtools', exact: true });
      const activity = page.getByRole('button', { name: /^Activity/ });
      await openDevtools.or(activity).first().waitFor();
      if (await openDevtools.isVisible()) await openDevtools.click();
      await activity.click();
      await page.getByRole('button', { name: 'Shared', exact: true }).click();
      return page.getByRole('region', { name: 'Shared runtime executions' });
    };
    const runtimeId = page =>
      page
        .getByRole('region', { name: 'Shared execution detail' })
        .getByText(/^Runtime /)
        .getAttribute('title');

    const first = await launch();
    const second = await open(await browser.newPage());
    await write(first, 'Una llamada');
    const peerEntry = second.locator('#entries li').filter({ hasText: 'Una llamada' });
    await peerEntry.waitFor();
    await peerEntry.getByLabel('Crear o reutilizar una etiqueta').fill('Amigos');
    await peerEntry.getByRole('button', { name: 'Agregar etiqueta' }).click();
    const ownerEntry = first.locator('#entries li').filter({ hasText: 'Una llamada' });
    await ownerEntry.getByRole('button', { name: 'Quitar etiqueta Amigos' }).waitFor();
    await first.getByRole('button', { name: 'Generar resumen' }).click();
    const activity = await showActivity(first);
    const waiting = activity.getByRole('button', { name: /JournalSummary\.generate waiting/ });
    await waiting.click();
    const ref = await waiting.locator('..').getAttribute('data-execution-id');
    assert.ok(ref);
    const originalRuntime = await runtimeId(first);
    assert.ok(originalRuntime);

    // Changing the source before shutdown makes replaying the count step detectable.
    await write(second, 'Una caminata');
    await first.locator('#entries li').filter({ hasText: 'Una caminata' }).waitFor();
    assert.equal(await waiting.count(), 1);
    assert.equal(await second.locator('#journal-summary p').count(), 0);
    await browser.close();
    browser = undefined;

    const reopened = await launch();
    const summaries = reopened.locator('#journal-summary p');
    await summaries.filter({ hasText: 'Resumen · 1 gratitudes' }).waitFor({ timeout: 20_000 });
    assert.equal(await summaries.count(), 1);
    assert.equal(await summaries.getAttribute('data-run-id'), ref);
    assert.equal(await reopened.locator('#entries li').count(), 2);

    const recoveredActivity = await showActivity(reopened);
    const completed = recoveredActivity.getByRole('button', {
      name: /JournalSummary\.generate completed/,
    });
    await completed.click();
    assert.equal(await completed.locator('..').getAttribute('data-execution-id'), ref);
    assert.notEqual(await runtimeId(reopened), originalRuntime);
    assert.equal(await recoveredActivity.locator('[data-execution-id]').count(), 1);

    await reopened.reload();
    await summaries.filter({ hasText: 'Resumen · 1 gratitudes' }).waitFor();
    assert.equal(await summaries.count(), 1);
    assert.equal(await summaries.getAttribute('data-run-id'), ref);
  } catch (error) {
    if (browserErrors.length) throw new Error(browserErrors.join('\n'), { cause: error });
    throw error;
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve => server.httpServer.close(resolve));
    await rm(profile, { recursive: true, force: true });
  }
});
