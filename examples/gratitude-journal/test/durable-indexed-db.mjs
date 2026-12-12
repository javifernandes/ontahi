import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';
import { build } from 'vite';

const bundle = await build({
  configFile: false,
  logLevel: 'error',
  build: {
    write: false,
    lib: {
      entry: fileURLToPath(new URL('./fixtures/durable-indexed-db-worker.js', import.meta.url)),
      name: 'DurableSummaryFixture',
      formats: ['iife'],
    },
  },
});
const workerSource = bundle[0].output.find(chunk => chunk.type === 'chunk').code;
const server = createServer((request, response) => {
  if (request.url === '/worker.js') {
    response.setHeader('Content-Type', 'text/javascript');
    response.end(workerSource);
  } else {
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><title>Durable storage proof</title>');
  }
});
const profile = await mkdtemp(join(tmpdir(), 'ontahi-durable-indexed-db-'));
let context;
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const open = async () => {
    context = await chromium.launchPersistentContext(profile, { headless: true });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(origin);
    return page;
  };
  const call = (page, action, token) =>
    page.evaluate(
      data =>
        new Promise((resolve, reject) => {
          const worker = new SharedWorker('/worker.js');
          worker.port.onmessage = ({ data: { result, error } }) => {
            worker.port.close();
            if (error) reject(new Error(error));
            else resolve(result);
          };
          worker.onerror = event => {
            worker.port.close();
            reject(new Error(event.message));
          };
          worker.port.postMessage(data);
        }),
      { action, token, runId: 'journal-summary' },
    );

  let page = await open();
  await call(page, 'checkpoint', 1);
  await context.close();

  page = await open();
  const checkpoint = {
    runId: 'journal-summary',
    token: 1,
    status: 'running',
    checkpoint: { version: 1, state: { step: 'summarize', processed: 2 } },
  };
  assert.deepEqual(await call(page, 'inspect'), { run: checkpoint, summaries: [] });

  const claims = await Promise.all([call(page, 'recover', 1), call(page, 'recover', 1)]);
  const recovered = { ...checkpoint, token: 2 };
  assert.deepEqual(claims.filter(Boolean), [recovered]);
  assert.equal(await call(page, 'complete', 1), false);
  assert.equal(await call(page, 'abort-completion', 2), false);
  assert.deepEqual(await call(page, 'inspect'), { run: recovered, summaries: [] });

  assert.equal(await call(page, 'complete', 2), true);
  await context.close();

  page = await open();
  assert.equal(await call(page, 'complete', 2), false);
  assert.deepEqual(await call(page, 'inspect'), {
    run: { ...recovered, status: 'completed' },
    summaries: [{ runId: 'journal-summary', entryCount: 2 }],
  });
  console.log(
    'IndexedDB recovery, competing claims, stale-write fencing, and atomic completion passed.',
  );
} finally {
  await context?.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
