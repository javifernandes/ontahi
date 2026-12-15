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
const provider = new Map();
const providerRequests = new Map();
const providerLookups = new Map();
const retryInvocations = new Map();
const json = (response, body) => {
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify(body));
};
const server = createServer((request, response) => {
  if (request.url?.startsWith('/retry-invocations/') && request.method === 'POST') {
    const id = decodeURIComponent(request.url.slice('/retry-invocations/'.length));
    retryInvocations.set(id, (retryInvocations.get(id) ?? 0) + 1);
    response.writeHead(204).end();
    return;
  }
  if (request.url?.startsWith('/effect/')) {
    const ref = decodeURIComponent(request.url.slice('/effect/'.length));
    const record = provider.get(ref);
    if (request.method === 'GET') {
      providerLookups.set(ref, (providerLookups.get(ref) ?? 0) + 1);
      if (!record) json(response, { kind: 'confirmed-absent' });
      else if (ref.startsWith('ambiguous-')) json(response, { kind: 'unknown' });
      else json(response, { kind: 'found', result: record });
      return;
    }
    if (request.method === 'POST') {
      providerRequests.set(ref, (providerRequests.get(ref) ?? 0) + 1);
      if (record) {
        json(response, record);
        return;
      }
      provider.set(ref, { externalReference: ref, receipt: `receipt:${ref}` });
      // Commit in the provider and hold the response until Chromium shuts down.
      return;
    }
  }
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

  assert.deepEqual(
    await call(page, 'storage-executor-cancel', undefined, 'cancelled', 'executor'),
    {
      cancelled: true,
      interrupted: true,
      published: false,
      status: 'cancelled',
    },
  );
  console.log('The browser executor interrupted its active checkpoint and persisted cancellation.');

  assert.deepEqual(await call(page, 'storage-legacy-upgrade'), {
    baseline: 'queued',
    preserved: 8640000000000001,
    failedWrite: 'Failure',
    valid: 'queued',
    after: 'queued',
  });

  const leased = 'lease-recovery';
  const firstOwner = await call(page, 'storage-lease-run', 'original', leased, 'lease-original');
  assert.equal(firstOwner.progress.phase, 'original');
  // The contender waits across the original expiry while the owner renews its token.
  const probe = action => call(page, action, undefined, leased, 'contender-before-close');
  assert.equal(await probe('storage-lease-probe'), true);
  const originalExpiry = Date.parse(firstOwner.runtime.executionLease.expiresAt);
  await new Promise(resolve => setTimeout(resolve, Math.max(0, originalExpiry - Date.now()) + 50));
  assert.equal(await probe('storage-lease-probe-pending'), true);
  const renewed = await call(page, 'storage-lease-read', undefined, leased, 'observer');
  assert.equal(renewed.status, 'running');
  assert.equal(renewed.updatedAt, firstOwner.updatedAt);
  assert.equal(renewed.runtime.executionLease.token, firstOwner.runtime.executionLease.token);
  assert.ok(renewed.runtime.executionLease.expiresAt > firstOwner.runtime.executionLease.expiresAt);
  await context.close();

  page = await open();
  const observation = call(page, 'storage-lease-observe', undefined, leased, 'observer');
  const contenders = await Promise.all([
    call(page, 'storage-lease-run', 'replacement-a', leased, 'lease-replacement-a'),
    call(page, 'storage-lease-run', 'replacement-b', leased, 'lease-replacement-b'),
  ]);
  const winner = contenders[0].result;
  assert.ok(['replacement-a', 'replacement-b'].includes(winner));
  assert.equal(contenders[1].result, winner);
  assert.notEqual(
    contenders[0].runtime.executionLease.token,
    firstOwner.runtime.executionLease.token,
  );
  const history = [
    ['queued', null],
    ['running', null],
    ['running', 'original'],
    ['running', 'original'],
    ['running', winner],
    ['completed', winner],
  ];
  assert.deepEqual(await observation, history);
  await context.close();
  page = await open();
  assert.deepEqual(
    await call(page, 'storage-lease-observe', undefined, leased, 'observer'),
    history,
  );
  console.log(
    'A replacement executor claimed the same run and observers replayed its ordered history.',
  );

  const timerRun = 'one-shot-timer';
  const dueAtMs = Date.now() + 4000;
  const dueAt = new Date(dueAtMs).toISOString();
  const parked = await call(page, 'storage-timer-start', dueAt, timerRun, 'timer-original');
  assert.equal(parked.source.status, 'waiting');
  assert.equal(parked.source.checkpoint.timer.dueAtMs, dueAtMs);
  assert.equal(parked.publications, 0);
  assert.ok(Date.now() < dueAtMs);
  await context.close();
  await new Promise(resolve => setTimeout(resolve, Math.max(0, dueAtMs - Date.now())));

  page = await open();
  assert.equal((await call(page, 'storage-timer-read', undefined, timerRun)).status, 'waiting');
  const timerOwners = await Promise.all([
    call(page, 'storage-timer-resume', undefined, timerRun, 'timer-replacement-a'),
    call(page, 'storage-timer-resume', undefined, timerRun, 'timer-replacement-b'),
  ]);
  assert.equal(
    timerOwners.reduce((sum, owner) => sum + owner.publications, 0),
    1,
  );
  for (const owner of timerOwners) {
    assert.equal(owner.source.runId, timerRun);
    assert.equal(owner.source.status, 'completed');
    assert.equal(owner.source.result, 'timer fired');
    assert.equal(owner.source.checkpoint, undefined);
  }
  assert.deepEqual(await call(page, 'storage-timer-history', undefined, timerRun), [
    'queued',
    'running',
    'waiting',
    'running',
    'completed',
  ]);
  console.log('One replacement resumed the original timer once after its deadline.');

  const approval = 'durable-approval';
  const pending = await call(
    page,
    'storage-interaction-start',
    undefined,
    approval,
    'approval-original',
  );
  assert.equal(pending.source.status, 'waiting');
  assert.equal(pending.source.checkpoint.interaction.id, 'approve-summary');
  assert.equal(pending.publications, 0);
  await context.close();

  page = await open();
  const denied = await call(
    page,
    'storage-interaction-respond',
    'denied',
    approval,
    'approval-denied',
  );
  assert.equal(denied.accepted, false);
  assert.equal(denied.source.status, 'waiting');
  const responses = await Promise.all([
    call(page, 'storage-interaction-respond', undefined, approval, 'approval-replacement-a'),
    call(page, 'storage-interaction-respond', undefined, approval, 'approval-replacement-b'),
  ]);
  assert.equal(responses.filter(response => response.accepted).length, 1);
  assert.equal(
    responses.reduce((sum, response) => sum + response.publications, 0),
    1,
  );
  const completed = responses.find(response => response.accepted).source;
  assert.equal(completed.runId, approval);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.result, 'approved');
  assert.deepEqual(await call(page, 'storage-interaction-history', undefined, approval), [
    'queued',
    'running',
    'waiting',
    'running',
    'running',
    'completed',
  ]);
  console.log('An authorized approval resumed the same run once after reopening.');

  const eventRun = 'retained-event';
  const waitingForEvent = await call(
    page,
    'storage-event-start',
    undefined,
    eventRun,
    'event-original',
  );
  assert.equal(waitingForEvent.source.status, 'waiting');
  assert.deepEqual(waitingForEvent.source.checkpoint.eventWait.correlation, { runId: eventRun });
  assert.equal(waitingForEvent.publications, 0);
  await context.close();

  page = await open();
  await call(page, 'storage-event-retain', 'unrelated', eventRun, 'event-ingress');
  const accepted = await call(page, 'storage-event-retain', 'matching', eventRun, 'event-ingress');
  assert.deepEqual(
    await call(page, 'storage-event-retain', 'matching', eventRun, 'event-ingress'),
    accepted,
  );
  assert.equal((await call(page, 'storage-event-read', undefined, eventRun)).status, 'waiting');
  await context.close();

  page = await open();
  const eventOwners = await Promise.all([
    call(page, 'storage-event-resume', undefined, eventRun, 'event-replacement-a'),
    call(page, 'storage-event-resume', undefined, eventRun, 'event-replacement-b'),
  ]);
  assert.equal(
    eventOwners.reduce((sum, owner) => sum + owner.publications, 0),
    1,
  );
  for (const owner of eventOwners) {
    assert.equal(owner.source.runId, eventRun);
    assert.equal(owner.source.status, 'completed');
    assert.equal(owner.source.result, 'retained summary');
  }
  assert.deepEqual(await call(page, 'storage-event-history', undefined, eventRun), [
    'queued',
    'running',
    'waiting',
    'running',
    'running',
    'completed',
  ]);
  console.log('A matching retained Event resumed the original run once across host replacements.');

  const early = 'deadline-early';
  const late = 'deadline-late';
  const retryId = 'retry-succeeds';
  const exhaustedId = 'retry-exhausts';
  const [earlyWait, lateWait, retryWait, exhaustWait] = await Promise.all([
    call(page, 'storage-event-deadline-start', undefined, early, 'deadline-original-a'),
    call(page, 'storage-event-deadline-start', undefined, late, 'deadline-original-b'),
    call(page, 'storage-retry-start', undefined, retryId, 'retry-original-a'),
    call(page, 'storage-retry-start', undefined, exhaustedId, 'retry-original-b'),
  ]);
  assert.equal(retryWait.status, 'waiting');
  assert.equal(exhaustWait.status, 'waiting');
  assert.equal(retryWait.checkpoint.state.retry.attempt, 2);
  assert.equal(retryWait.checkpoint.state.retry.policy.maxAttempts, 2);
  assert.ok(retryWait.checkpoint.timer.dueAtMs > Date.now());
  const earlyEvent = await call(
    page,
    'storage-event-retain',
    'early-event',
    early,
    'deadline-ingress',
  );
  assert.ok(earlyEvent.occurredAt < earlyWait.source.checkpoint.eventWait.timeoutAt);
  await context.close();

  page = await open();
  const wakeAt = Math.max(
    Date.parse(lateWait.source.checkpoint.eventWait.timeoutAt),
    Date.parse(earlyWait.source.checkpoint.eventWait.timeoutAt),
    retryWait.checkpoint.timer.dueAtMs,
    exhaustWait.checkpoint.timer.dueAtMs,
  );
  await new Promise(resolve => setTimeout(resolve, Math.max(0, wakeAt - Date.now()) + 30));
  const lateEvent = await call(
    page,
    'storage-event-retain',
    'late-event',
    late,
    'deadline-ingress',
  );
  assert.ok(lateEvent.occurredAt >= lateWait.source.checkpoint.eventWait.timeoutAt);
  await context.close();

  page = await open();
  const [won, timed, retried, exhausted] = await Promise.all([
    call(page, 'storage-event-deadline-resume', undefined, early, 'deadline-replacement-a'),
    call(page, 'storage-event-deadline-resume', undefined, late, 'deadline-replacement-b'),
    call(page, 'storage-retry-resume', undefined, retryId, 'retry-replacement-a'),
    call(page, 'storage-retry-resume', undefined, exhaustedId, 'retry-replacement-b'),
  ]);
  assert.equal(won.source.result, 'retained summary');
  assert.equal(timed.source.result, 'deadline elapsed');
  assert.equal(won.publications, 1);
  assert.equal(timed.publications, 1);
  assert.deepEqual(retried.result, {
    attempt: 2,
    providerKey: retryWait.checkpoint.state.retry.prepared.providerKey,
  });
  assert.equal(retried.runId, retryId);
  assert.equal(exhausted.status, 'failed');
  assert.equal(exhausted.error.code, 'task_effect_retry_exhausted');
  assert.equal(exhausted.checkpoint.state.retry.attempt, 2);
  assert.equal(retryInvocations.get(exhaustedId), 2);
  assert.equal(
    (await call(page, 'storage-retry-resume', undefined, exhaustedId, 'retry-exhausted-check'))
      .status,
    'failed',
  );
  assert.equal(retryInvocations.get(exhaustedId), 2);
  console.log('Event deadlines and retry budgets survived browser shutdown.');

  const effectIds = ['recoverable-effect', 'ambiguous-effect'];
  await Promise.all(effectIds.map(id => call(page, 'storage-effect-start', undefined, id, id)));
  const waitForCommit = async () => {
    const deadline = Date.now() + 5000;
    while (!effectIds.every(id => provider.has(id))) {
      if (Date.now() >= deadline) throw new Error('Provider did not receive both writes');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  await waitForCommit();
  const authorityId = 'revoked-effect';
  await call(page, 'storage-effect-seed', undefined, authorityId, authorityId);
  await context.close();

  page = await open();
  const [recoveredEffect, ambiguousEffect, deniedEffect] = await Promise.all([
    ...effectIds.map(id => call(page, 'storage-effect-resume', undefined, id, id)),
    call(page, 'storage-effect-resume', 'denied', authorityId, authorityId),
  ]);
  assert.equal(recoveredEffect.runId, effectIds[0]);
  assert.equal(recoveredEffect.status, 'completed');
  assert.equal(ambiguousEffect.status, 'failed');
  assert.equal(ambiguousEffect.error.code, 'task_effect_outcome_ambiguous');
  assert.equal(ambiguousEffect.checkpoint.state.externalReference, effectIds[1]);
  assert.equal(deniedEffect.status, 'failed');
  assert.equal(deniedEffect.error.code, 'task_execution_access_denied');
  assert.deepEqual(
    effectIds.map(id => providerRequests.get(id)),
    [1, 1],
  );
  assert.equal(providerRequests.has(authorityId), false);
  const lookups = providerLookups.get(effectIds[1]);
  assert.equal(lookups, 2);
  assert.equal(
    (await call(page, 'storage-effect-resume', undefined, effectIds[1], 'ambiguous-check')).status,
    'failed',
  );
  assert.equal(providerRequests.get(effectIds[1]), 1);
  assert.equal(providerLookups.get(effectIds[1]), lookups);
  console.log(
    'External effects reconciled after lost replies, and revoked runs made no provider write.',
  );

  console.log(
    'IndexedDB recovery, competing claims, stale-write fencing, and atomic completion passed.',
  );
} finally {
  await context?.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
