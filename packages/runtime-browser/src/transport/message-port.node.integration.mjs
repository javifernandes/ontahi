import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { MessageChannel, Worker, threadId } from 'node:worker_threads';

import { createEntityRef } from '@ontahi/core';
import { createRuntimeProtocolExchange, runtimeProtocolError } from '@ontahi/core/runtime/protocol';
import { connectMessagePort } from '@ontahi/runtime-browser';

import {
  createEvaluationReceiver,
  evaluationId,
  openSubmissionGraph,
  Submission,
} from './node-operation-host.test-support.mjs';

const createFixture = async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ontahi-node-placement-'));
  const filename = join(directory, 'graph.sqlite');
  const database = new DatabaseSync(filename);
  database.exec(`
    CREATE TABLE submissions (id TEXT PRIMARY KEY, answer TEXT NOT NULL, grade TEXT NOT NULL);
    INSERT INTO submissions VALUES ('one', 'Paris', 'ungraded'), ('two', 'Lyon', 'ungraded');
  `);
  database.close();
  t.after(async () => {
    await unlink(filename);
    await rmdir(directory);
  });
  return filename;
};

const waitForWorkerEntry = worker => once(worker, 'message', { signal: AbortSignal.timeout(5000) });

const mountWorker = (filename, hold) => {
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(new URL('./node-operation-worker.test-support.mjs', import.meta.url), {
    workerData: { port: port2, filename, hold },
    transferList: [port2],
  });
  const client = connectMessagePort(port1, { timeoutMs: 5000 });
  return { worker, client };
};

const composeEvaluation = ({ filename, placement, hold = false }) => {
  // The main runtime reads the same database after the worker commits via its own connection.
  const reader = openSubmissionGraph(filename);
  const mounted = placement[evaluationId] === 'worker' ? mountWorker(filename, hold) : undefined;
  const localOwners = [];
  const local = createEvaluationReceiver({
    graph: reader.graph,
    onInvoke: () => localOwners.push(threadId),
  });
  const transport = {
    request: (request, options) => {
      const target = request.family === 'operation' && placement[request.body?.operationId];
      if (target === 'main') return local(request, undefined, options);
      if (target === 'worker' && mounted) return mounted.client.transport.request(request, options);
      return Promise.resolve(
        runtimeProtocolError('dispatch_unavailable', 'No eligible execution placement', request),
      );
    },
  };
  const exchange = createRuntimeProtocolExchange({ transport });
  return {
    worker: mounted?.worker,
    localOwners,
    evaluate: id =>
      exchange({
        family: 'operation',
        body: {
          version: 1,
          kind: 'invoke',
          operationId: evaluationId,
          input: { submission: createEntityRef(Submission, { id }) },
        },
      }),
    read: reader.read,
    async close() {
      mounted?.client.close();
      await mounted?.worker.terminate();
      reader.close();
    },
  };
};

test('composition moves the same graph Operation to a worker', async t => {
  const mainFile = await createFixture(t);
  const workerFile = await createFixture(t);
  const main = composeEvaluation({ filename: mainFile, placement: { [evaluationId]: 'main' } });
  const remote = composeEvaluation({
    filename: workerFile,
    placement: { [evaluationId]: 'worker' },
  });
  try {
    for (const [id, grade] of [
      ['one', 'correct'],
      ['two', 'incorrect'],
    ]) {
      const evidence = waitForWorkerEntry(remote.worker);
      const [result, [{ threadId: owner }]] = await Promise.all([remote.evaluate(id), evidence]);
      assert.deepEqual(result, await main.evaluate(id));
      assert.deepEqual(result.result.value, { grade });
      assert.equal(owner, remote.worker.threadId);
      assert.notEqual(owner, threadId);
    }
    const missing = await remote.evaluate('missing');
    assert.deepEqual(missing, await main.evaluate('missing'));
    assert.equal(missing.result.ok, false);
    assert.deepEqual(remote.localOwners, []);
    assert.deepEqual(main.localOwners, [threadId, threadId, threadId]);
    assert.deepEqual(await remote.read(), await main.read());
    assert.deepEqual(await remote.read(), [
      { id: 'one', answer: 'Paris', grade: 'correct' },
      { id: 'two', answer: 'Lyon', grade: 'incorrect' },
    ]);
  } finally {
    await Promise.all([main.close(), remote.close()]);
  }
});

test('terminating an in-flight worker rejects without evaluating or mutating locally', async t => {
  const filename = await createFixture(t);
  const remote = composeEvaluation({
    filename,
    placement: { [evaluationId]: 'worker' },
    hold: true,
  });
  try {
    const terminated = waitForWorkerEntry(remote.worker).then(() => remote.worker.terminate());
    const failed = assert.rejects(remote.evaluate('one'), /MessagePort disconnected/);
    await Promise.all([terminated, failed]);
    await assert.rejects(remote.evaluate('one'), /MessagePort disconnected/);
    assert.deepEqual(remote.localOwners, []);
    assert.equal((await remote.read()).find(row => row.id === 'one').grade, 'ungraded');
  } finally {
    await remote.close();
  }
});
