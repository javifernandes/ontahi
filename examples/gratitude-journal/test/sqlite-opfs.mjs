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
  const url = `http://127.0.0.1:${port}/?storage=sqlite`;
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
  const first = 'Una gratitud guardada en OPFS';
  const second = 'Otra gratitud después de reabrir';
  const initial = await open();
  assert.equal(await initial.locator('#entries li').count(), 0);
  await add(initial, first, 0);
  await initial.close();
  await browser.close();
  browser = undefined;

  const reopened = await open();
  assert.deepEqual(await reopened.locator('#entries li').allTextContents(), [first]);
  await add(reopened, second, 1);
  assert.deepEqual(await reopened.locator('#entries li').allTextContents(), [first, second]);
  console.log('SQLite OPFS retained the journal across two browser sessions.');
} finally {
  await browser?.close();
  if (server) await server.close();
  await rm(profile, { recursive: true, force: true });
}
