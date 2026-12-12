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
  const url = `http://127.0.0.1:${port}/${indexedDb ? '' : '?storage=sqlite'}`;
  const open = async () => {
    browser = await chromium.launchPersistentContext(profile, { headless: true });
    const page = browser.pages()[0] ?? (await browser.newPage());
    // Keep the test independent of a date rollover between the two browser sessions.
    await page.clock.setFixedTime(new Date('2026-12-12T12:00:00Z'));
    await page.goto(url);
    await page.locator('#journal').waitFor({ state: 'visible' });
    return page;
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
  const initial = await open();
  assert.equal(await items(initial).count(), 0);
  await add(initial, first, 0);
  await add(initial, second, 1);
  const invalid = '㍿'.repeat(14);
  const firstTagInput = items(initial).first().getByLabel('Crear o reutilizar una etiqueta');
  await firstTagInput.fill(invalid);
  await items(initial).first().getByRole('button', { name: 'Agregar etiqueta' }).click();
  await initial.getByRole('alert').filter({ hasText: 'entre 1 y 40' }).waitFor();
  assert.equal(await firstTagInput.inputValue(), invalid);
  await tag(initial, 0, 'Amigos');
  assert.equal(await firstTagInput.inputValue(), '');
  await tag(initial, 1, 'amigos');
  await close(initial);

  const reopened = await open();
  assert.deepEqual(await texts(reopened), [first, second]);
  assert.equal(await reopened.getByRole('button', { name: 'Quitar etiqueta Amigos' }).count(), 2);
  await items(reopened).nth(0).getByRole('button', { name: 'Quitar etiqueta Amigos' }).click();
  await items(reopened)
    .nth(0)
    .getByRole('button', { name: 'Quitar etiqueta Amigos' })
    .waitFor({ state: 'detached' });
  await reopened.getByLabel('Filtrar por etiqueta').selectOption({ label: 'Amigos' });
  await items(reopened).filter({ hasText: first }).waitFor({ state: 'detached' });
  assert.deepEqual(await texts(reopened), [second]);
  await close(reopened);

  const verified = await open();
  assert.deepEqual(await texts(verified), [first, second]);
  assert.equal(
    await items(verified).nth(0).getByRole('button', { name: 'Quitar etiqueta Amigos' }).count(),
    0,
  );
  assert.equal(
    await items(verified).nth(1).getByRole('button', { name: 'Quitar etiqueta Amigos' }).count(),
    1,
  );
  await verified.getByLabel('Filtrar por etiqueta').selectOption({ label: 'Amigos' });
  await items(verified).filter({ hasText: first }).waitFor({ state: 'detached' });
  assert.deepEqual(await texts(verified), [second]);
  console.log(
    `${indexedDb ? 'IndexedDB' : 'SQLite OPFS'} retained reusable tags and unlinking across browser sessions.`,
  );
} finally {
  await browser?.close();
  if (server) await server.close();
  await rm(profile, { recursive: true, force: true });
}
