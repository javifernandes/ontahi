import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Effect } from 'effect';
import { storage } from '../worker-restart/task-host.mjs';

const exec = promisify(execFile);
const vercel = process.env.VERCEL_CLI ?? 'vercel';
const preview = process.env.ONTAHI_MANAGED_QUEUE_PREVIEW;
assert.ok(preview, 'Set ONTAHI_MANAGED_QUEUE_PREVIEW to the isolated preview URL.');
const key = await readFile('.probe-key', 'utf8');
const ref = { taskId: 'Fixture.managedQueueAck', runId: 'managed-recovered-run' };
const admission = { key: 'managed-lost-enqueue-ack', policy: 'skip-if-completed' };

async function rpc(body, expectedStatus = 200) {
  const { stdout } = await exec(
    vercel,
    [
      'curl',
      '/api/queue-proof',
      '--deployment',
      preview,
      '--',
      '--silent',
      '--show-error',
      '--request',
      'POST',
      '--header',
      `Authorization: Bearer ${key}`,
      '--header',
      'Content-Type: application/json',
      '--write-out',
      '\n%{http_code}',
      '--data',
      JSON.stringify(body),
    ],
    { timeout: 25_000 },
  );
  const split = stdout.trimEnd().lastIndexOf('\n');
  const status = Number(stdout.slice(split + 1));
  const result = JSON.parse(stdout.slice(0, split));
  assert.equal(status, expectedStatus, JSON.stringify(result));
  return result;
}

if (process.argv[2] === 'first') {
  const prepared = await rpc({ action: 'prepare', ref });
  const admitted = await Effect.runPromise(storage.admit(ref, admission));
  assert.equal(admitted.created, true);
  const earliestDelivery = Date.now() + 70_000;
  await writeFile('staged.json', JSON.stringify({ ref, ...prepared, earliestDelivery }), {
    mode: 0o600,
  });
  const lost = await rpc({ action: 'send', journal: prepared.journal }, 503);
  assert.equal(lost.acknowledgment, 'intentionally withheld');
  console.log('first dispatcher ended without queue receipt');
} else {
  const staged = JSON.parse(await readFile('staged.json', 'utf8'));
  const admitted = await Effect.runPromise(
    storage.admit({ ...ref, runId: 'replacement-proposal' }, admission),
  );
  assert.equal(admitted.created, false);
  assert.equal(admitted.source.runId, staged.ref.runId);
  const observed = await rpc({ action: 'inspect', runId: staged.runId });
  console.log('before retry', JSON.stringify(observed));
  assert.equal(observed.status, 'pending');
  assert.ok(observed.runs.every(runId => runId === staged.runId));
  const recovered = await rpc({ action: 'retry', journal: staged.journal });
  console.log('replacement dispatcher', JSON.stringify(recovered));
  assert.equal(recovered.action, 'enqueued');
  assert.equal(recovered.runId, staged.runId);
  await Effect.runPromise(
    storage.attachRuntimeRef(ref, { name: 'vercel-workflow', runId: staged.runId }),
  );
  for (let i = 0; i < 12; i++) {
    const result = await rpc({ action: 'inspect', runId: staged.runId });
    if (result.status === 'completed') {
      assert.ok(
        Date.now() < staged.earliestDelivery,
        'fresh attempt required: original delivery window reached',
      );
      assert.equal(result.result.runId, ref.runId);
      assert.equal(result.result.taskId, ref.taskId);
      assert.deepEqual(result.runs, [staged.runId]);
      assert.equal(result.events.filter(event => event === 'run_created').length, 1);
      assert.equal(result.events.filter(event => event === 'step_started').length, 1);
      assert.equal(result.events.filter(event => event === 'step_completed').length, 1);
      await Effect.runPromise(storage.update(ref, { status: 'completed', result: result.result }));
      console.log('completion', JSON.stringify(result));
      await writeFile('completed.json', JSON.stringify(result));
      break;
    }
    if (i === 11 || result.status === 'failed') throw new Error(JSON.stringify(result));
    await sleep(2_000);
  }
  await sleep(75_000);
  const after = await rpc({ action: 'inspect', runId: staged.runId });
  assert.deepEqual(after, JSON.parse(await readFile('completed.json', 'utf8')));
  console.log('after original delayed delivery window', JSON.stringify(after));
}
