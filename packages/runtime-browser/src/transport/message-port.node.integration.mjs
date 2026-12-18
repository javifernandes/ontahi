import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { threadId } from 'node:worker_threads';

import { createEntityRef } from '@ontahi/core';
import {
  createRuntimeProtocolRequest,
  createRuntimeProtocolDispatcher,
  createRuntimeTopologyHandler,
  parseRuntimeProtocolResponse,
  RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY,
  externalTarget,
  inProcess,
  isRuntimeProtocolError,
  topology,
} from '@ontahi/core/runtime/protocol';
import { createExpressRuntimeProtocolHandler } from '@ontahi/runtime-express/runtime-protocol';
import { nodeWorker } from '@ontahi/runtime-browser/node';
import express from 'express';

import { createTopologyQueries } from './classroom-topology.test-support.mjs';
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
  enablePlacement = false,
  allowPlacement = false,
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
  const outcomes = new Map();
  const parent = new AsyncLocalStorage();
  processReceiver?.child.on('message', execution => executions.push(execution));
  const local = createEvaluationReceiver({
    graph: reader.graph,
    admitEvaluation,
    runtimeId: `thread:${threadId}`,
    invokeEvaluation: async submission => {
      const current = parent.getStore();
      const response = await invoke(evaluationId, { submission }, current?.requested);
      current?.decisions.push(...(response.metadata?.placement?.decisions ?? []));
      return response.body.result;
    },
    onInvoke: execution => {
      executions.push({ ...execution, threadId });
      if (execution.operationId === evaluationId) localOwners.push(threadId);
    },
  });
  const mainRuntimeId = `thread:${threadId}`;
  const instances = new Map([[mainRuntimeId, { id: mainRuntimeId, targetId: 'main' }]]);
  const observeInstance = (targetId, id, owner) => {
    instances.set(id, { id, targetId });
    owner.once('exit', () => instances.delete(id));
  };
  if (processReceiver)
    observeInstance('process', `process:${processReceiver.child.pid}`, processReceiver.child);
  const config = {
    defaultTarget: 'main',
    placements: placement,
    targets: {
      main: inProcess({
        receiver: (request, options) => {
          const context = {
            requestId: request.id,
            requested: request.accepts?.includes(RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY),
            decisions: [],
          };
          return parent.run(context, () => local(request, context, options));
        },
      }),
      ...(placement[evaluationId] === 'worker'
        ? {
            worker: nodeWorker({
              entry: new URL('./node-operation-worker.test-support.mjs', import.meta.url),
              data: { filename, hold, admitEvaluation },
              onStart: owner => {
                worker = owner;
                observeInstance('worker', `thread:${owner.threadId}`, owner);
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
  };
  const topologyQueries = createTopologyQueries({
    operationIds: [submissionId, evaluationId],
    targetIds: Object.keys(config.targets),
    placements: config.placements,
    defaultTarget: config.defaultTarget,
    instances,
  });
  const runtime = await topology(config)
    .start({
      authorizePlacement: enablePlacement ? () => allowPlacement : undefined,
      checkTarget: (_operationId, targetId) =>
        targetId !== 'main' && parent.getStore() && requireSharedUnitOfWork
          ? 'Remote evaluation cannot share the caller Unit of Work'
          : undefined,
      onRoute: (requestId, decision) => {
        routes.push({
          requestId,
          operationId: decision.operationId,
          parentId: parent.getStore()?.requestId,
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
  // Host-local diagnostic projection. It contains no request or response payloads.
  const invoke = async (operationId, input, requestPlacement = false) => {
    const request = createRuntimeProtocolRequest({
      id: randomUUID(),
      family: 'operation',
      body: { version: 1, kind: 'invoke', operationId, input },
      ...(requestPlacement ? { accepts: [RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY] } : {}),
    });
    let response;
    try {
      response = await runtime.transport.request(request);
    } catch (error) {
      outcomes.set(request.id, { kind: 'reply-unavailable' });
      throw error;
    }
    const parsed = parseRuntimeProtocolResponse(response, request);
    if (!parsed.success) throw new Error(parsed.error.error.message);
    if (isRuntimeProtocolError(parsed.response)) {
      outcomes.set(request.id, { kind: 'protocol-rejected', code: parsed.response.error.code });
      throw new Error(parsed.response.error.message);
    }
    outcomes.set(request.id, {
      kind: parsed.response.body.result?.ok ? 'completed' : 'operation-failed',
    });
    return parsed.response;
  };
  const inspectPlacement = () =>
    routes.map(route => {
      const execution = executions.find(entry => entry.requestId === route.requestId);
      return {
        requestId: route.requestId,
        operationId: route.operationId,
        ...(route.parentId ? { parentId: route.parentId } : {}),
        declared: Object.hasOwn(placement, route.operationId)
          ? { kind: 'explicit', target: placement[route.operationId] }
          : { kind: 'default', target: 'main' },
        resolved: route.rejection
          ? {
              kind: 'rejected',
              target: route.target,
              reason: route.rejection,
              ...(route.rejection === 'incompatible_target' && requireSharedUnitOfWork
                ? { requirement: 'shared-unit-of-work' }
                : {}),
            }
          : { kind: 'selected', target: route.target, transport: route.transport },
        ...(execution
          ? {
              observed:
                execution.pid !== undefined
                  ? { kind: 'process', pid: execution.pid }
                  : { kind: 'thread', threadId: execution.threadId },
            }
          : {}),
        ...(outcomes.has(route.requestId) ? { outcome: outcomes.get(route.requestId) } : {}),
      };
    });
  const ref = id => createEntityRef(Submission, { id });
  return {
    worker,
    processReceiver,
    localOwners,
    routes,
    executions,
    inspectPlacement,
    topologyQueries,
    evaluate: async id => (await invoke(evaluationId, { submission: ref(id) })).body,
    submit: async id => (await invoke(submissionId, { submission: ref(id) })).body,
    submitEnvelope: (id, requested) => invoke(submissionId, { submission: ref(id) }, requested),
    read: reader.read,
    async close() {
      await runtime.close();
      instances.delete(mainRuntimeId);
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
      const [placement] = await app.topologyQueries.forOperation(evaluationId);
      assert.equal(placement.source, 'explicit');
      assert.equal(placement.target.id, target);
      assert.deepEqual(placement.target.instances, [
        {
          id: app.processReceiver
            ? `process:${app.processReceiver.child.pid}`
            : `thread:${app.worker?.threadId ?? threadId}`,
          targetId: target,
        },
      ]);
      const [submitPlacement] = await app.topologyQueries.forOperation(submissionId);
      assert.equal(submitPlacement.source, 'default');
      assert.equal(submitPlacement.target.id, 'main');
      const [destination] = await app.topologyQueries.forTarget(target);
      assert.deepEqual(
        destination.operations.map(operation => operation.id),
        target === 'main' ? [evaluationId, submissionId] : [evaluationId],
      );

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
      const [submitEvidence, evaluationEvidence] = app.inspectPlacement();
      assert.deepEqual(submitEvidence.declared, { kind: 'default', target: 'main' });
      assert.deepEqual(evaluationEvidence, {
        requestId: evaluate.requestId,
        operationId: evaluationId,
        parentId: submit.requestId,
        declared: { kind: 'explicit', target },
        resolved: { kind: 'selected', target, transport: expectedTransport },
        observed: app.processReceiver
          ? { kind: 'process', pid: app.processReceiver.child.pid }
          : { kind: 'thread', threadId: app.worker?.threadId ?? threadId },
        outcome: { kind: 'completed' },
      });
      assert.equal((await app.read())[0].grade, 'correct');
    } finally {
      await app.close();
    }
  });
}

test('keeps the worker assignment queryable after the worker exits', async t => {
  const app = await composeEvaluation({
    filename: await createFixture(t),
    placement: { [evaluationId]: 'worker' },
  });
  try {
    const [before] = await app.topologyQueries.forTarget('worker');
    assert.equal(before.instances.length, 1);
    await app.worker.terminate();
    const [after] = await app.topologyQueries.forTarget('worker');
    assert.deepEqual(after, { ...before, instances: [] });
    const [placement] = await app.topologyQueries.forOperation(evaluationId);
    assert.equal(placement.target.id, 'worker');
    assert.deepEqual(placement.target.instances, []);
    assert.equal(app.executions.length, 0);
  } finally {
    await app.close();
  }
});

test('CLI reads the authorized Classroom topology over Runtime Protocol', async t => {
  const classroom = await composeEvaluation({
    filename: await createFixture(t),
    placement: { [evaluationId]: 'worker' },
  });
  t.after(() => classroom.close());
  const token = randomUUID();
  const dispatcher = createRuntimeProtocolDispatcher({
    handlers: {
      'runtime.topology': createRuntimeTopologyHandler({
        authorize: context => context.allowed,
        inspect: async () => ({
          kind: 'topology-snapshot',
          targets: (
            await Promise.all(['main', 'worker'].map(id => classroom.topologyQueries.forTarget(id)))
          ).flat(),
        }),
      }),
    },
  });
  const http = express();
  http.disable('x-powered-by');
  http.post(
    '/runtime',
    express.json(),
    createExpressRuntimeProtocolHandler({
      context: request => ({ allowed: request.get('authorization') === `Bearer ${token}` }),
      dispatcher,
    }),
  );
  const server = http.listen(0, '127.0.0.1');
  t.after(
    () =>
      new Promise((resolve, reject) => server.close(error => (error ? reject(error) : resolve()))),
  );
  await once(server, 'listening');
  const run = credential =>
    promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(
          new URL('../../../../examples/classroom/bin/runtime-topology.mjs', import.meta.url),
        ),
        `http://127.0.0.1:${server.address().port}/runtime`,
      ],
      { env: { ...process.env, ONTAHI_TOPOLOGY_TOKEN: credential } },
    );
  const { stdout } = await run(token);
  const { targets } = JSON.parse(stdout);
  assert.deepEqual(targets[1], {
    id: 'worker',
    instances: [{ id: `thread:${classroom.worker.threadId}` }],
    operations: [{ id: evaluationId, source: 'explicit' }],
  });
  await assert.rejects(
    run('denied'),
    error => error.code === 1 && error.stderr.includes('Topology access denied'),
  );
});

for (const [target, transport] of [
  ['main', 'in-process'],
  ['worker', 'message-port'],
  ['process', 'http'],
]) {
  test(`returns authorized placement evidence for a nested evaluation on ${target}`, async t => {
    const app = await composeEvaluation({
      filename: await createFixture(t),
      placement: { [evaluationId]: target },
      enablePlacement: true,
      allowPlacement: true,
    });
    try {
      const response = await app.submitEnvelope('one', true);
      assert.deepEqual(response.body.result.value, { grade: 'correct' });
      assert.deepEqual(response.metadata.placement.decisions, [
        {
          requestId: response.id,
          operationId: submissionId,
          targetId: 'main',
          source: 'default',
          transport: 'in-process',
          observedRuntimeId: `thread:${threadId}`,
          outcome: 'completed',
        },
        {
          requestId: app.routes[1].requestId,
          operationId: evaluationId,
          targetId: target,
          source: 'explicit',
          transport,
          observedRuntimeId: app.processReceiver
            ? `process:${app.processReceiver.child.pid}`
            : `thread:${app.worker?.threadId ?? threadId}`,
          outcome: 'completed',
        },
      ]);
      const ordinary = await app.submitEnvelope('two', false);
      assert.deepEqual(ordinary.body.result.value, { grade: 'incorrect' });
      assert.equal(ordinary.metadata, undefined);
    } finally {
      await app.close();
    }
  });
}

for (const enablePlacement of [false, true]) {
  test(`omits placement if the host is ${enablePlacement ? 'enabled but denies access' : 'disabled'}`, async t => {
    const app = await composeEvaluation({
      filename: await createFixture(t),
      placement: { [evaluationId]: 'main' },
      enablePlacement,
    });
    try {
      const response = await app.submitEnvelope('one', true);
      assert.equal(response.body.result.ok, true);
      assert.equal(response.metadata, undefined);
    } finally {
      await app.close();
    }
  });
}

const sharedUnitOfWorkError = 'Remote evaluation cannot share the caller Unit of Work';
for (const [target, config, message] of [
  ['worker', { admitEvaluation: false }, 'Evaluation denied by receiver'],
  ['worker', { requireSharedUnitOfWork: true }, sharedUnitOfWorkError],
  ['process', { requireSharedUnitOfWork: true }, sharedUnitOfWorkError],
]) {
  test(`nested rejection on ${target} leaves the grade unchanged: ${message}`, async t => {
    const app = await composeEvaluation({
      filename: await createFixture(t),
      placement: { [evaluationId]: target },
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
      const [, evaluationEvidence] = app.inspectPlacement();
      assert.equal(evaluationEvidence.observed, undefined);
      if (config.requireSharedUnitOfWork) {
        assert.deepEqual(app.localOwners, []);
        assert.deepEqual(evaluationEvidence.resolved, {
          kind: 'rejected',
          target,
          reason: 'incompatible_target',
          requirement: 'shared-unit-of-work',
        });
        assert.deepEqual(evaluationEvidence.outcome, {
          kind: 'protocol-rejected',
          code: 'dispatch_unavailable',
        });
      } else {
        assert.equal(evaluationEvidence.resolved.kind, 'selected');
        assert.deepEqual(evaluationEvidence.outcome, { kind: 'operation-failed' });
      }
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

    const [, evaluationEvidence] = app.inspectPlacement();
    assert.deepEqual(evaluationEvidence.observed, { kind: 'process', pid: execution.pid });
    assert.deepEqual(evaluationEvidence.outcome, { kind: 'reply-unavailable' });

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
