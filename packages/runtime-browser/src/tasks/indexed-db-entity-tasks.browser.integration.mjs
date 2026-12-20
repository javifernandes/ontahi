import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';
import { createServer } from 'vite';

test('two browser hosts recover the same IndexedDB Entity checkpoint and fence the former owner', async () => {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('../..', import.meta.url)),
    server: { host: '127.0.0.1', port: 0, hmr: false },
    plugins: [
      {
        name: 'indexeddb-test-page',
        configureServer({ middlewares }) {
          middlewares.use((request, response, next) => {
            if (request.url !== '/') return next();
            response.setHeader('Content-Type', 'text/html');
            response.end('<!doctype html><title>IndexedDB Entity checkpoint</title>');
          });
        },
      },
    ],
  });
  try {
    await server.listen();
    const address = server.httpServer.address();
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext();
      const namespace = `ontahi-entity-tasks-${randomUUID()}`;
      const open = async host => {
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${address.port}/`);
        await page.evaluate(
          async ({ namespace, host }) => {
            const { mount } =
              await import('/src/tasks/indexed-db-entity-tasks.browser.test-support.ts');
            globalThis.host = await mount(namespace, host);
          },
          { namespace, host },
        );
        return page;
      };

      const first = await open('first');
      const ref = await first.evaluate(() => globalThis.host.start());
      await first.evaluate(ref => globalThis.host.begin(ref), ref);
      const second = await open('second');
      const parked = await second.evaluate(ref => globalThis.host.source(ref), ref);
      assert.equal(parked.status, 'running');
      assert.deepEqual(parked.checkpoint.state, { step: 'finish', draft: 'REPORT' });

      await second.evaluate(() => globalThis.host.setClock(109));
      assert.equal(await second.evaluate(ref => globalThis.host.claim(ref), ref), undefined);

      await second.evaluate(() => globalThis.host.setClock(110));
      await second.evaluate(ref => globalThis.host.begin(ref), ref);
      // The old host still believes its deadline has not elapsed. The persisted epoch fences it.
      const late = await first.evaluate(() => globalThis.host.finish());
      assert.deepEqual(late, { ok: false, reason: 'task_worker_lease_lost' });

      assert.deepEqual(await second.evaluate(() => globalThis.host.finish()), {
        ok: true,
        executed: true,
      });
      assert.equal(await first.evaluate(() => globalThis.host.preparations()), 1);
      assert.equal(await second.evaluate(() => globalThis.host.preparations()), 0);

      await first.evaluate(() => globalThis.host.stageReport());
      await second.evaluate(() => globalThis.host.writeReport());
      assert.match(
        await first.evaluate(() => globalThis.host.commitStagedReport()),
        /committed changes/,
      );
      assert.deepEqual(await second.evaluate(() => globalThis.host.readReports()), [
        { id: 'winner', title: 'Committed' },
      ]);

      await first.close();
      await second.reload();
      await second.evaluate(async namespace => {
        const { mount } =
          await import('/src/tasks/indexed-db-entity-tasks.browser.test-support.ts');
        globalThis.host = await mount(namespace, 'reopened');
      }, namespace);
      const completed = await second.evaluate(ref => globalThis.host.source(ref), ref);
      assert.equal(completed.taskId, ref.taskId);
      assert.equal(completed.runId, ref.runId);
      assert.equal(completed.status, 'completed');
      assert.equal(completed.result, 'second: REPORT');
      assert.equal(completed.checkpoint, undefined);
    } finally {
      await browser.close();
    }
  } finally {
    await server.close();
  }
});
