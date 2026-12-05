import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const vercel = process.env.VERCEL_CLI ?? 'vercel';
const { deployment } = JSON.parse(await readFile('deployment.json', 'utf8'));
const key = await readFile('.probe-key', 'utf8');
const runId = process.env.ONTAHI_MANAGED_PROBE_RUN_ID ?? 'managed-postgres-queue-ack-run';
let previousRuns;

async function request(kind, allowFailure = false) {
  const { stdout } = await exec(
    vercel,
    [
      'curl',
      '/api/queue-proof',
      '--deployment',
      deployment.url,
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
      JSON.stringify({ kind, runId }),
    ],
    { timeout: 35_000 },
  );
  const split = stdout.trimEnd().lastIndexOf('\n');
  const status = Number(stdout.slice(split + 1));
  if (allowFailure) {
    assert.ok(status >= 500, `expected lost response, received HTTP ${status}`);
    const body = stdout.slice(0, split);
    const response = body.trimStart().startsWith('{') ? JSON.parse(body) : undefined;
    assert.equal(response?.error, undefined, 'unexpected handler error before the crash');
    return status;
  }
  assert.equal(status, 200, stdout.slice(0, 600));
  const result = JSON.parse(stdout.slice(0, split));
  if (kind === 'inspect') result.runs = result.runs.filter(id => !previousRuns.includes(id));
  return result;
}

if (process.argv[2] === 'first') {
  assert.deepEqual(await request('init'), { ok: true });
  previousRuns = (await request('baseline')).runs;
  await writeFile('baseline.json', JSON.stringify(previousRuns));
  console.log('first dispatcher HTTP', await request('send', true));
  const pending = await request('inspect');
  console.log('before recovery', JSON.stringify(pending));
  assert.equal(pending.task.runId, runId);
  assert.equal(pending.task.status, 'queued');
  assert.equal(pending.status, 'pending');
  assert.equal(pending.task.journal, pending.workflowId);
  assert.equal(pending.task.attached, undefined);
  assert.equal(pending.count, 0);
  assert.equal(pending.receipts.length, 1, 'the managed queue must accept the original message');
  assert.deepEqual(pending.events, ['run_created']);
  assert.ok(pending.runs.every(id => id === pending.workflowId));
  await writeFile('pending.json', JSON.stringify(pending));
} else {
  previousRuns = JSON.parse(await readFile('baseline.json', 'utf8'));
  const pending = JSON.parse(await readFile('pending.json', 'utf8'));
  let attached = 0;
  for (let i = 0; i < 12 && attached === 0; i++) {
    const poll = await request('poll');
    assert.deepEqual(poll.failures, []);
    attached += poll.attached;
    if (attached === 0) await sleep(1_000);
  }
  assert.equal(attached, 1);
  console.log('recovery worker attached', pending.workflowId);
  let completed;
  for (let i = 0; i < 20; i++) {
    const state = await request('inspect');
    if (state.status === 'failed') throw new Error(JSON.stringify(state));
    if (state.task.status === 'completed' && state.status === 'completed') {
      completed = state;
      break;
    }
    await sleep(1_000);
  }
  assert.ok(completed, 'managed run did not complete');
  assert.equal(completed.task.runId, runId);
  assert.equal(completed.task.result.runId, runId);
  assert.equal(completed.task.attached, pending.workflowId);
  assert.equal(completed.task.journal, undefined);
  assert.equal(completed.task.lease, undefined);
  assert.deepEqual(completed.runs, [pending.workflowId]);
  assert.equal(completed.count, 1);
  for (const event of ['run_created', 'step_started', 'step_completed']) {
    assert.equal(completed.events.filter(value => value === event).length, 1);
  }
  console.log('completed', JSON.stringify(completed));
  assert.deepEqual(await request('poll'), { attached: 0, failures: [] });
  const readmitted = await request('readmission');
  assert.equal(readmitted.runId, runId);
  assert.equal(readmitted.admission, 'already-completed');
  await writeFile('completed.json', JSON.stringify(completed));
  await sleep(80_000);
  const after = await request('inspect');
  assert.deepEqual(after, completed);
  await writeFile('after.json', JSON.stringify(after));
  console.log('after delayed delivery', JSON.stringify(after));
}
