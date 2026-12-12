import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { threadId } from 'node:worker_threads';

import { createEntityRef } from '@ontahi/core';
import { externalTarget, inProcess, topology } from '@ontahi/core/runtime/protocol';
import { nodeWorker } from '@ontahi/runtime-browser/node';

import {
  createEvaluationReceiver,
  evaluationId,
  openSubmissionGraph,
  Submission,
  submissionId,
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

const mountProcess = async (filename, admitEvaluation, dropReply) => {
  const credential = randomUUID();
  const child = fork(new URL('./node-operation-process.test-support.mjs', import.meta.url));
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  };
  try {
    const ready = once(child, 'message', { signal: AbortSignal.timeout(5000) });
    child.send({ filename, credential, dropReply });
    const [{ url, kind }] = await ready;
    assert.equal(kind, 'ready');
    return {
      child,
      stop,
      request: async (request, options) => {
        const timeout = AbortSignal.timeout(5000);
        const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(admitEvaluation ? { authorization: `Bearer ${credential}` } : {}),
            },
            redirect: 'error',
            body: JSON.stringify(request),
            signal,
          });
          return await response.json();
        } catch (cause) {
          throw new Error('HTTP evaluation outcome unavailable', { cause });
        }
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
};

const composeEvaluation = async ({
  filename,
  placement,
  hold = false,
  admitEvaluation = true,
  requireSharedUnitOfWork = false,
  dropReply = false,
}) => {
  // The main runtime reads the same database after the worker commits via its own connection.
  const reader = openSubmissionGraph(filename);
  let worker;
  const processReceiver =
    placement[evaluationId] === 'process'
      ? await mountProcess(filename, admitEvaluation, dropReply).catch(error => {
          reader.close();
          throw error;
        })
      : undefined;
  const localOwners = [];
  const routes = [];
  const executions = [];
  const parent = new AsyncLocalStorage();
  processReceiver?.child.on('message', execution => executions.push(execution));
  const local = createEvaluationReceiver({
    graph: reader.graph,
    admitEvaluation,
    invokeEvaluation: async submission =>
      (await runtime.invoke(evaluationId, { submission })).result,
    onInvoke: execution => {
      executions.push({ ...execution, threadId });
      if (execution.operationId === evaluationId) localOwners.push(threadId);
    },
  });
  const deployment = topology({
    defaultTarget: 'main',
    placements: placement,
    targets: {
      main: inProcess({
        receiver: (request, options) =>
          parent.run(request.id, () => local(request, { requestId: request.id }, options)),
      }),
      ...(placement[evaluationId] === 'worker'
        ? {
            worker: nodeWorker({
              entry: new URL('./node-operation-worker.test-support.mjs', import.meta.url),
              data: { filename, hold, admitEvaluation },
              onStart: owner => {
                worker = owner;
                owner.on('message', execution => executions.push(execution));
              },
            }),
          }
        : {}),
      ...(processReceiver
        ? {
            process: externalTarget({
              descriptor: { kind: 'http' },
              request: processReceiver.request,
            }),
          }
        : {}),
    },
  });
  const runtime = await deployment
    .start({
      checkTarget: (_operationId, targetId) =>
        targetId !== 'main' && parent.getStore() && requireSharedUnitOfWork
          ? 'Remote evaluation cannot share the caller Unit of Work'
          : undefined,
      onRoute: (requestId, decision) => {
        routes.push({
          requestId,
          operationId: decision.operationId,
          parentId: parent.getStore(),
          target: decision.targetId,
          ...(decision.kind === 'selected'
            ? { transport: decision.transport.descriptor?.kind }
            : { rejection: decision.reason }),
        });
      },
    })
    .catch(async error => {
      await processReceiver?.stop();
      reader.close();
      throw error;
    });
  const ref = id => createEntityRef(Submission, { id });
  return {
    worker,
    processReceiver,
    localOwners,
    routes,
    executions,
    evaluate: id => runtime.invoke(evaluationId, { submission: ref(id) }),
    submit: id => runtime.invoke(submissionId, { submission: ref(id) }),
    read: reader.read,
    async close() {
      await runtime.close();
      await processReceiver?.stop();
      reader.close();
    },
  };
};

test('composition moves the same graph Operation to a worker', async t => {
  const mainFile = await createFixture(t);
  const workerFile = await createFixture(t);
  const main = await composeEvaluation({
    filename: mainFile,
    placement: { [evaluationId]: 'main' },
  });
  const remote = await composeEvaluation({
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
  assert.equal(remote.worker.threadId, -1);
});

test('terminating an in-flight worker fails the caller without evaluating or mutating locally', async t => {
  const filename = await createFixture(t);
  const remote = await composeEvaluation({
    filename,
    placement: { [evaluationId]: 'worker' },
    hold: true,
  });
  try {
    const terminated = waitForWorkerEntry(remote.worker).then(() => remote.worker.terminate());
    const [result] = await Promise.all([remote.submit('one'), terminated]);
    assert.equal(result.result.ok, false);
    assert.match(result.result.message, /MessagePort disconnected/);
    await assert.rejects(remote.evaluate('one'), /MessagePort disconnected/);
    assert.deepEqual(remote.localOwners, []);
    assert.equal((await remote.read()).find(row => row.id === 'one').grade, 'ungraded');
  } finally {
    await remote.close();
  }
});

for (const [target, expectedTransport] of [
  ['main', 'in-process'],
  ['worker', 'message-port'],
  ['process', 'http'],
]) {
  test(`semantic submit links its evaluation to the ${target} runtime`, async t => {
    const app = await composeEvaluation({
      filename: await createFixture(t),
      placement: { [evaluationId]: target },
    });
    try {
      const owner = app.worker ?? app.processReceiver?.child;
      const workerEntry = owner ? waitForWorkerEntry(owner) : Promise.resolve();
      const [result] = await Promise.all([app.submit('one'), workerEntry]);
      assert.deepEqual(result.result.value, { grade: 'correct' });
      const [submit, evaluate] = app.routes;
      assert.equal(app.routes.length, 2);
      assert.equal(submit.operationId, submissionId);
      assert.equal(evaluate.operationId, evaluationId);
      assert.equal(evaluate.parentId, submit.requestId);
      assert.equal(evaluate.target, target);
      assert.equal(evaluate.transport, expectedTransport);
      assert.deepEqual(app.executions, [
        { operationId: submissionId, requestId: submit.requestId, threadId },
        {
          operationId: evaluationId,
          requestId: evaluate.requestId,
          ...(app.processReceiver
            ? { pid: app.processReceiver.child.pid }
            : { threadId: app.worker?.threadId ?? threadId }),
        },
      ]);
      assert.equal((await app.read())[0].grade, 'correct');
    } finally {
      await app.close();
    }
  });
}

for (const [config, message] of [
  [{ admitEvaluation: false }, 'Evaluation denied by receiver'],
  [{ requireSharedUnitOfWork: true }, 'Remote evaluation cannot share the caller Unit of Work'],
]) {
  test(`nested rejection leaves the grade unchanged: ${message}`, async t => {
    const app = await composeEvaluation({
      filename: await createFixture(t),
      placement: { [evaluationId]: 'worker' },
      ...config,
    });
    try {
      const result = await app.submit('one');
      assert.equal(result.result.ok, false);
      assert.equal(result.result.message, message);
      assert.equal(app.routes.length, 2);
      assert.deepEqual(
        app.executions.map(({ operationId }) => operationId),
        [submissionId],
      );
      if (config.requireSharedUnitOfWork)
        assert.equal(app.routes[1].rejection, 'incompatible_target');
      assert.equal((await app.read())[0].grade, 'ungraded');
    } finally {
      await app.close();
    }
  });
}

test('HTTP receiver denies a request without an admitted credential', async t => {
  const app = await composeEvaluation({
    filename: await createFixture(t),
    placement: { [evaluationId]: 'process' },
    admitEvaluation: false,
  });
  try {
    const result = await app.submit('one');
    assert.equal(result.result.message, 'Evaluation denied by receiver');
    assert.deepEqual(
      app.executions.map(execution => execution.operationId),
      [submissionId],
    );
    assert.equal((await app.read())[0].grade, 'ungraded');
  } finally {
    await app.close();
  }
});

test('a failed worker startup closes a previously mounted worker', async t => {
  const filename = await createFixture(t);
  let mounted;
  const deployment = topology({
    targets: {
      ready: nodeWorker({
        entry: new URL('./node-operation-worker.test-support.mjs', import.meta.url),
        data: { filename },
        onStart: worker => {
          mounted = worker;
        },
      }),
      broken: nodeWorker({
        entry: new URL('./missing-worker-entry.mjs', import.meta.url),
      }),
    },
    placements: {},
  });
  await assert.rejects(deployment.start(), /missing-worker-entry/);
  assert.equal(mounted.threadId, -1);
});

test('HTTP reply lost after commit leaves an ambiguous outcome and stopping the receiver fails closed', async t => {
  const app = await composeEvaluation({
    filename: await createFixture(t),
    placement: { [evaluationId]: 'process' },
    dropReply: true,
  });
  try {
    const evidence = waitForWorkerEntry(app.processReceiver.child);
    const [result, [execution]] = await Promise.all([app.submit('one'), evidence]);
    assert.equal(result.result.ok, false);
    assert.equal(result.result.message, 'HTTP evaluation outcome unavailable');
    assert.equal(execution.pid, app.processReceiver.child.pid);
    assert.notEqual(execution.pid, process.pid);
    assert.equal(execution.requestId, app.routes[1].requestId);
    assert.equal(app.executions.filter(item => item.operationId === evaluationId).length, 1);
    assert.equal((await app.read())[0].grade, 'correct');

    await app.processReceiver.stop();
    const stopped = await app.submit('two');
    assert.equal(stopped.result.ok, false);
    assert.deepEqual(app.localOwners, []);
    assert.equal((await app.read())[1].grade, 'ungraded');
    assert.equal(app.executions.filter(item => item.operationId === evaluationId).length, 1);
  } finally {
    await app.close();
  }
});
