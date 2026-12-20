import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';
import { createServer } from 'vite';

const waitFor = async (read, matches) => {
  const deadline = Date.now() + 10_000;
  let value = await read();
  while (!matches(value) && Date.now() < deadline) {
    await setTimeout(25);
    value = await read();
  }
  return value;
};

test('IndexedDB Entity checkpoint ownership across browser tabs', async t => {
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
      const open = async (host, fixtureNamespace = namespace, leaseMs = 10) => {
        const page = await context.newPage();
        await page.goto(`http://127.0.0.1:${address.port}/`);
        await page.evaluate(
          async ({ namespace, host, leaseMs }) => {
            const { mount } =
              await import('/src/tasks/indexed-db-entity-tasks.browser.test-support.ts');
            globalThis.host = await mount(namespace, host, leaseMs);
          },
          { namespace: fixtureNamespace, host, leaseMs },
        );
        return page;
      };

      await t.test('recovers a checkpoint and fences the former owner', async () => {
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
        await second.close();
      });

      await t.test('renews across deadlines and recovers after closing the owner tab', async () => {
        const renewalNamespace = `${namespace}-renewal`;
        const first = await open('first', renewalNamespace, 300);
        const second = await open('second', renewalNamespace, 300);
        const ref = await first.evaluate(() => globalThis.host.start());
        await first.evaluate(() => globalThis.host.beginWorker());
        const lease = () => second.evaluate(ref => globalThis.host.lease(ref), ref);
        const initial = await lease();
        assert.equal(initial.leaseUntil, 400);
        assert.equal(initial.epoch, 1);

        for (const [clock, deadline] of [
          [300, 600],
          [500, 800],
        ]) {
          await first.evaluate(clock => globalThis.host.setClock(clock), clock);
          const renewed = await waitFor(lease, value => value?.leaseUntil === deadline);
          assert.deepEqual(renewed, { ...initial, leaseUntil: deadline });
          await second.evaluate(clock => globalThis.host.setClock(clock), clock + 101);
          assert.equal(await second.evaluate(ref => globalThis.host.claim(ref), ref), undefined);
        }

        await first.close();
        await second.evaluate(() => globalThis.host.setClock(799));
        assert.equal(await second.evaluate(ref => globalThis.host.claim(ref), ref), undefined);
        assert.deepEqual(await lease(), { ...initial, leaseUntil: 800 });

        await second.evaluate(() => globalThis.host.setClock(800));
        await second.evaluate(() => globalThis.host.beginWorker());
        const takeover = await lease();
        assert.notEqual(takeover.owner, initial.owner);
        assert.equal(takeover.epoch, initial.epoch + 1);
        assert.equal(await second.evaluate(() => globalThis.host.preparations()), 0);
        await second.evaluate(() => globalThis.host.finish());
        const completed = await waitFor(
          () => second.evaluate(ref => globalThis.host.source(ref), ref),
          value => value.status === 'completed',
        );
        assert.equal(completed.status, 'completed');
        assert.equal(completed.taskId, ref.taskId);
        assert.equal(completed.runId, ref.runId);
        assert.equal(completed.result, 'second: REPORT');
        await second.close();
      });
      await t.test('parks a Timer, closes its tab, and resumes it when due', async () => {
        const timerNamespace = `${namespace}-timer`;
        const first = await open('first', timerNamespace, 300);
        const dueAtMs = 1_000;
        const dueAt = new Date(dueAtMs).toISOString();
        const invalid = await first.evaluate(() => globalThis.host.start('not an instant'));
        assert.deepEqual(await first.evaluate(() => globalThis.host.runNext()), invalid);
        const invalidSnapshot = await first.evaluate(ref => globalThis.host.snapshot(ref), invalid);
        assert.equal(invalidSnapshot.status, 'failed');
        assert.equal(invalidSnapshot.error.code, 'task_definition_invalid');

        const ref = await first.evaluate(dueAt => globalThis.host.start(dueAt), dueAt);
        assert.deepEqual(await first.evaluate(() => globalThis.host.runNext()), ref);
        const waiting = await first.evaluate(ref => globalThis.host.lease(ref), ref);
        assert.deepEqual(waiting, { owner: null, epoch: 1, leaseUntil: 0 });
        assert.equal(await first.evaluate(() => globalThis.host.preparations()), 2);
        await first.close();

        const second = await open('second', timerNamespace, 300);
        await second.evaluate(now => globalThis.host.setClock(now), dueAtMs - 1);
        const parked = await second.evaluate(ref => globalThis.host.snapshot(ref), ref);
        assert.equal(parked.status, 'waiting');
        assert.deepEqual(parked.waitingOn, { kind: 'timer', dueAt });
        assert.equal(await second.evaluate(() => globalThis.host.runNext()), undefined);
        assert.equal(await second.evaluate(ref => globalThis.host.claim(ref), ref), undefined);

        await second.evaluate(now => globalThis.host.setClock(now), dueAtMs);
        await second.evaluate(() => globalThis.host.beginWorker());
        const resumed = await second.evaluate(ref => globalThis.host.source(ref), ref);
        assert.equal(resumed.status, 'running');
        assert.equal(resumed.checkpoint.timer, undefined);
        assert.equal(resumed.checkpoint.timerResume, true);
        assert.deepEqual(resumed.checkpoint.state, { step: 'finish', draft: 'REPORT' });
        const lease = await second.evaluate(ref => globalThis.host.lease(ref), ref);
        assert.equal(lease.epoch, waiting.epoch + 1);
        await second.evaluate(() => globalThis.host.finish());
        const completed = await waitFor(
          () => second.evaluate(ref => globalThis.host.source(ref), ref),
          value => value.status === 'completed',
        );
        assert.equal(completed.status, 'completed');
        assert.equal(completed.taskId, ref.taskId);
        assert.equal(completed.runId, ref.runId);
        assert.equal(completed.result, 'second: REPORT');
        assert.equal(completed.checkpoint, undefined);
        assert.equal(await second.evaluate(() => globalThis.host.preparations()), 0);
        assert.equal(await second.evaluate(ref => globalThis.host.claim(ref), ref), undefined);
        await second.close();
      });
      await t.test(
        'accepts one competing Interaction response and resumes the original run',
        async () => {
          const interactionNamespace = `${namespace}-interaction`;
          const first = await open('first', interactionNamespace, 300);
          const second = await open('second', interactionNamespace, 300);
          const ref = await first.evaluate(() => globalThis.host.start(undefined, true));
          assert.deepEqual(await first.evaluate(() => globalThis.host.runNext()), ref);
          const parked = await second.evaluate(ref => globalThis.host.snapshot(ref), ref);
          assert.equal(parked.status, 'waiting');
          assert.equal(parked.interaction.id, 'report-approval');
          assert.equal(parked.interaction.kind, 'approval');
          assert.equal(await second.evaluate(() => globalThis.host.runNext()), undefined);
          assert.deepEqual(
            await second.evaluate(
              ref => globalThis.host.respond(ref, 'approve', 'different-user'),
              ref,
            ),
            { error: 'task_interaction_access_denied' },
          );
          assert.deepEqual(
            await second.evaluate(ref => globalThis.host.respond(ref, 'invalid'), ref),
            { error: 'invalid_task_interaction_response' },
          );

          const decisions = ['approve', 'reject'];
          const responses = await Promise.all(
            [first, second].map((page, index) =>
              page.evaluate(({ ref, decision }) => globalThis.host.respond(ref, decision), {
                ref,
                decision: decisions[index],
              }),
            ),
          );
          assert.deepEqual(responses.filter(Boolean), [ref]);
          const accepted = decisions[responses.findIndex(Boolean)];
          const recorded = await second.evaluate(ref => globalThis.host.source(ref), ref);
          assert.equal(recorded.status, 'running');
          assert.deepEqual(recorded.checkpoint.response, {
            interactionId: 'report-approval',
            decision: accepted,
          });
          assert.equal(recorded.checkpoint.interaction, undefined);
          await Promise.all(
            [first, second].map(page => page.evaluate(() => globalThis.host.finish())),
          );
          const runs = await Promise.all(
            [first, second].map(page => page.evaluate(() => globalThis.host.runNext())),
          );
          assert.deepEqual(runs.filter(Boolean), [ref]);
          const completed = await second.evaluate(ref => globalThis.host.source(ref), ref);
          assert.equal(completed.taskId, ref.taskId);
          assert.equal(completed.runId, ref.runId);
          assert.equal(completed.status, 'completed');
          assert.equal(completed.result, `${accepted}: REPORT`);
          assert.equal(completed.checkpoint, undefined);
          assert.equal(await first.evaluate(() => globalThis.host.preparations()), 1);
          assert.equal(await second.evaluate(() => globalThis.host.preparations()), 0);
          assert.equal(
            await second.evaluate(ref => globalThis.host.respond(ref, 'reject'), ref),
            undefined,
          );
          await first.close();
          await second.close();
        },
      );
      await t.test(
        'rolls back Event consumption with the checkpoint and lets one tab resume',
        async () => {
          const eventNamespace = `${namespace}-event`;
          const first = await open('first', eventNamespace, 300);
          const second = await open('second', eventNamespace, 300);
          const unrelated = await first.evaluate(() => globalThis.host.publishEvent('unrelated'));
          const original = await first.evaluate(() => globalThis.host.publishEvent('Report'));
          const ref = await first.evaluate(() => globalThis.host.start(undefined, false, true));
          assert.deepEqual(await first.evaluate(() => globalThis.host.runNext()), ref);
          const source = () => second.evaluate(ref => globalThis.host.source(ref), ref);
          const receipt = occurrenceId =>
            second.evaluate(
              ({ ref, occurrenceId }) => globalThis.host.eventConsumption(ref, occurrenceId),
              {
                ref,
                occurrenceId,
              },
            );
          const waiting = await source();
          assert.equal(waiting.status, 'waiting');
          assert.equal(waiting.checkpoint.eventWait.id, 'report-ready');
          assert.deepEqual(waiting.checkpoint.state, { step: 'finish', draft: 'REPORT' });
          const before = await second.evaluate(ref => globalThis.host.lease(ref), ref);
          assert.equal(await receipt(original.occurrenceId), null);

          assert.deepEqual(
            await first.evaluate(ref => globalThis.host.abortEventCommit(ref), ref),
            {
              aborted: true,
              failure: 'task_run_store_failed',
            },
          );
          assert.deepEqual(await source(), waiting);
          assert.deepEqual(await second.evaluate(ref => globalThis.host.lease(ref), ref), before);
          assert.equal(await receipt(original.occurrenceId), null);

          const runs = Promise.all(
            [first, second].map(page => page.evaluate(() => globalThis.host.runNext())),
          );
          const resumed = await waitFor(source, value => value.checkpoint?.eventSettled === true);
          assert.equal(resumed.status, 'running');
          assert.equal(resumed.checkpoint.eventResume.occurrenceId, original.occurrenceId);
          assert.equal(resumed.checkpoint.eventWait, undefined);
          const committed = await receipt(original.occurrenceId);
          assert.equal(committed.occurrenceId, original.occurrenceId);
          await Promise.all(
            [first, second].map(page => page.evaluate(() => globalThis.host.finish())),
          );
          assert.deepEqual((await runs).filter(Boolean), [ref]);
          const completed = await source();
          assert.equal(completed.taskId, ref.taskId);
          assert.equal(completed.runId, ref.runId);
          assert.equal(completed.status, 'completed');
          assert.equal(completed.result, original.occurrenceId);
          assert.equal(completed.checkpoint, undefined);
          const consumed = await receipt(original.occurrenceId);
          assert.deepEqual(consumed, committed);
          assert.equal(await receipt(unrelated.occurrenceId), null);
          assert.equal(await first.evaluate(() => globalThis.host.runNext()), undefined);
          assert.deepEqual(await receipt(original.occurrenceId), consumed);
          assert.equal(await first.evaluate(() => globalThis.host.preparations()), 1);
          assert.equal(await second.evaluate(() => globalThis.host.preparations()), 0);
          await first.close();
          await second.close();
        },
      );
      await t.test(
        'publishes a business write and retained Event in the same IndexedDB commit',
        async () => {
          const publicationNamespace = `${namespace}-publication`;
          const observer = await open('observer', publicationNamespace, 300);
          const ref = await observer.evaluate(() => globalThis.host.start(undefined, false, true));
          assert.deepEqual(await observer.evaluate(() => globalThis.host.runNext()), ref);
          const readReports = () => observer.evaluate(() => globalThis.host.readReports());
          const readEvent = occurrenceId =>
            observer.evaluate(id => globalThis.host.readPublishedEvent(id), occurrenceId);

          const rollback = await open('publisher', publicationNamespace, 300);
          const rejectedId = await rollback.evaluate(() =>
            globalThis.host.stagePublication('rejected'),
          );
          assert.deepEqual(await readReports(), []);
          assert.equal(await readEvent(rejectedId), null);
          assert.deepEqual(
            await rollback.evaluate(() => globalThis.host.finishPublication('rollback')),
            {
              committed: false,
              message: 'forced publication rollback',
            },
          );
          const invalid = await rollback.evaluate(() =>
            globalThis.host.recoverInvalidPublication(),
          );
          assert.equal(invalid.committed, false);
          assert.match(invalid.message, /requires version/);
          await rollback.close();
          assert.deepEqual(await readReports(), []);
          assert.equal(await readEvent(rejectedId), null);
          assert.equal(await observer.evaluate(() => globalThis.host.runNext()), undefined);

          const publisher = await open('publisher', publicationNamespace, 300);
          const occurrenceId = await publisher.evaluate(() =>
            globalThis.host.stagePublication('published'),
          );
          assert.deepEqual(await readReports(), []);
          assert.equal(await readEvent(occurrenceId), null);
          assert.deepEqual(
            await publisher.evaluate(() => globalThis.host.finishPublication('commit')),
            {
              committed: true,
            },
          );
          await publisher.close();
          assert.deepEqual(await readReports(), [{ id: 'published', title: 'Report' }]);
          assert.equal((await readEvent(occurrenceId)).occurrenceId, occurrenceId);
          assert.equal(await readEvent(rejectedId), null);

          await observer.evaluate(() => globalThis.host.finish());
          assert.deepEqual(await observer.evaluate(() => globalThis.host.runNext()), ref);
          const completed = await observer.evaluate(ref => globalThis.host.source(ref), ref);
          assert.equal(completed.status, 'completed');
          assert.equal(completed.result, occurrenceId);
          assert.equal(await observer.evaluate(() => globalThis.host.runNext()), undefined);
          await observer.close();
        },
      );
      await t.test('settles failed checkpoints and keeps the worker running', async () => {
        const page = await open('worker', `${namespace}-failures`, 300);
        await page.evaluate(() => globalThis.host.startWorker());
        const readStatus = (ref, status) =>
          waitFor(
            () => page.evaluate(ref => globalThis.host.source(ref), ref),
            value => value.status === status,
          );
        const failing = await page.evaluate(() =>
          globalThis.host.start(undefined, false, false, true),
        );
        const failed = await readStatus(failing, 'failed');
        assert.equal(failed.status, 'failed');
        assert.equal(failed.error.code, 'report_unavailable');
        assert.equal(failed.checkpoint, undefined);

        await page.evaluate(() => globalThis.host.finish());
        const next = await page.evaluate(() => globalThis.host.start());
        const completed = await readStatus(next, 'completed');
        assert.equal(completed.status, 'completed');
        assert.equal(completed.result, 'worker: REPORT');
        await page.close();
      });
    } finally {
      await browser.close();
    }
  } finally {
    await server.close();
  }
});
