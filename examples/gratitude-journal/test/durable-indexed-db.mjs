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
  const call = (page, action, token, runId = 'journal-summary', workerName = 'fixture') =>
    page.evaluate(
      data =>
        new Promise((resolve, reject) => {
          const worker = new SharedWorker('/worker.js', data.workerName);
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
      { action, token, runId, workerName },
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
  const admitted = await Promise.all([
    call(page, 'storage-admit', undefined, 'candidate-a', 'storage-a'),
    call(page, 'storage-admit', undefined, 'candidate-b', 'storage-b'),
  ]);
  assert.equal(admitted.filter(item => item.created).length, 1);
  const id = admitted[0].source.runId;
  assert.equal(admitted[1].source.runId, id);
  await call(page, 'storage-start', undefined, id, 'storage-a');
  await context.close();

  page = await open();
  const callStorage = (action, owner = 'storage-a') => call(page, action, undefined, id, owner);
  assert.deepEqual((await callStorage('storage-read')).checkpoint, {
    version: 1,
    state: { step: 'summarize' },
  });
  const takeovers = await Promise.all([
    callStorage('storage-claim'),
    callStorage('storage-claim', 'storage-b'),
  ]);
  assert.equal(takeovers.filter(Boolean).length, 1);
  assert.equal(await callStorage('storage-finish-stale'), undefined);
  assert.equal((await callStorage('storage-cancel')).status, 'cancelled');
  assert.equal(await callStorage('storage-finish-after-cancel'), undefined);
  assert.equal((await callStorage('storage-read', 'storage-b')).status, 'cancelled');
  console.log(
    'IndexedDB TaskStorage proved atomic admission, takeover, fencing, and cancellation writes.',
  );

  console.log(
    'IndexedDB recovery, competing claims, stale-write fencing, and atomic completion passed.',
  );
} finally {
  await context?.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
