import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { deserialize, serialize } from 'node:v8';

import { setTimeout as delay } from 'node:timers/promises';
import { createSubmissionJournal, withSubmissionClaim } from './submission.mjs';

const server = createServer(async (incoming, outgoing) => {
  try {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const request = new Request(new URL(incoming.url, origin), {
      method: incoming.method,
      headers: incoming.headers,
      ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
    });
    const response = await handle(request);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error(error);
    outgoing.writeHead(500);
    outgoing.end('Worker request failed.');
  }
});

await new Promise(resolve =>
  server.listen(
    Number(process.env.FIXTURE_HTTP_PORT ?? 0),
    process.env.FIXTURE_HTTP_PORT ? '0.0.0.0' : '127.0.0.1',
    resolve,
  ),
);
const origin = `http://127.0.0.1:${server.address().port}`;
process.env.WORKFLOW_LOCAL_BASE_URL = process.env.FIXTURE_FLOW_RELAY ?? origin;

const require = createRequire(import.meta.url);
const { POST: flow } = require('./.well-known/workflow/v1/flow.js');
const { POST: step } = require('./.well-known/workflow/v1/step.js');
const { getWorld, setWorld } = await import('workflow/runtime');
const { getRun, resumeHook, start } = await import('workflow/api');
const { Effect } = await import('effect');
const taskHost = await import('./task-host.mjs');
await taskHost.initializeStorage();
const { acceptRaceEvent, storage, task } = taskHost;
const { createVercelWorkflowTaskRuntime, createVercelWorkflowSubmission } = await import(
  process.env.ONTAHI_RUNTIME_URL
);

const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
let workflowName = 'recover';
if (process.env.FIXTURE_EVENT_RACE === '1') workflowName = 'recoverEventRace';
if (process.env.FIXTURE_TIMER === '1') workflowName = 'recoverTimer';
const workflow = Object.assign(
  () => {
    throw new Error('Workflows execute through the compiled Workflow endpoint.');
  },
  { workflowId: manifest.workflows['workflows/recover.ts'][workflowName].workflowId },
);
const crashPoint = process.env.FIXTURE_SUBMISSION_CRASH;
let reachedBoundary;
let recoveryState;
let releaseRecovery;
let delayedCreate;
let releaseProvider;
let heldDelivery;
let releaseDelivery;
const holdUntilKilled = () => new Promise(() => {});
const world = getWorld();
const journal = createSubmissionJournal(world);
const adapterCrash = process.env.FIXTURE_ADAPTER_CRASH;
if (adapterCrash === 'before provider create') {
  const create = world.events.create.bind(world.events);
  world.events.create = async (...args) => {
    if (args[1].eventType === 'run_created') {
      reachedBoundary = adapterCrash;
      await holdUntilKilled();
    }
    return create(...args);
  };
}
if (adapterCrash === 'after queue accepted') {
  const enqueue = world.queue.bind(world);
  world.queue = async (...args) => {
    const receipt = await enqueue(...args);
    if (args[1].runInput) {
      reachedBoundary = adapterCrash;
      await holdUntilKilled();
    }
    return receipt;
  };
}

const postgresLease = process.env.FIXTURE_CLAIM_DATABASE_URL
  ? createVercelWorkflowSubmission(storage, 6_000)
  : undefined;
const withPostgresLease = async (ref, recover, onContention) => {
  const signal = AbortSignal.timeout(20_000);
  let owner = await Effect.runPromise(postgresLease.claim(ref));
  while (!owner) {
    const source = await Effect.runPromise(storage.loadSource(ref));
    if (source.runtime.runId) return recover();
    onContention();
    await delay(40, undefined, { signal });
    owner = await Effect.runPromise(postgresLease.claim(ref));
  }
  const stop = new AbortController();
  const renew = async () => {
    if (!(await Effect.runPromise(postgresLease.renew(owner)))) throw new SubmissionLeaseLost();
  };
  const heartbeat = (async () => {
    while (!stop.signal.aborted) {
      await delay(500, undefined, { signal: stop.signal });
      await renew();
    }
  })().catch(error => {
    if (!stop.signal.aborted && !(error instanceof SubmissionLeaseLost)) console.error(error);
  });
  try {
    return await recover({ owner, assertOwned: renew });
  } finally {
    stop.abort();
    await heartbeat;
  }
};
class SubmissionLeaseLost extends Error {}
const pauseAt = boundary => () => {
  reachedBoundary = boundary;
  return holdUntilKilled();
};

if (crashPoint === 'response lost') {
  const createEvent = world.events.create.bind(world.events);
  world.events.create = async (runId, event, options) => {
    const accepted = await createEvent(runId, event, options);
    if (event.eventType === 'run_created') {
      reachedBoundary = 'response lost';
      await holdUntilKilled();
    }
    return accepted;
  };
}

const runtime = createVercelWorkflowTaskRuntime({
  taskRunStore:
    crashPoint === 'before submission'
      ? {
          ...storage,
          admit: (input, admission) =>
            storage.admit(input, admission).pipe(
              Effect.tap(() => {
                reachedBoundary = 'before submission';
                return Effect.promise(holdUntilKilled);
              }),
            ),
        }
      : storage,
  resolveWorkflow: () => workflow,
  ...(postgresLease ? { submissionLeaseMs: 6_000 } : {}),
  ...(process.env.FIXTURE_ADAPTER_RECOVERY ? { submissionRecovery: true } : {}),
});

const inspectCheckpoint = async ref => {
  const source = await Effect.runPromise(storage.loadSource(ref));
  if (workflowName !== 'recover') {
    const { data } = await getWorld().events.list({ runId: source.runtime.runId });
    const completed = new Set(
      data.filter(event => event.eventType === 'wait_completed').map(event => event.correlationId),
    );
    const timerPending = data.some(
      event => event.eventType === 'wait_created' && !completed.has(event.correlationId),
    );
    return Response.json({
      checkpoint: source.checkpoint,
      timerPending,
    });
  }
  const hook = await getWorld()
    .hooks.getByToken(`restart:${ref.runId}`)
    .catch(() => undefined);
  return Response.json({ checkpoint: source.checkpoint, hookReady: Boolean(hook) });
};

const createThroughDelayedProvider = async args => {
  const response = await fetch(process.env.FIXTURE_LATE_PROVIDER_URL, {
    method: 'POST',
    body: serialize(args),
  });
  if (response.ok) return true;
  const result = await response.json();
  if (
    response.status === 409 &&
    result.reason === 'EntityConflictError' &&
    result.runId === args[0]
  ) {
    return false;
  }
  throw new Error(`Unexpected delayed provider response: ${JSON.stringify(result)}`);
};

let pollingSubmissions = false;
const pollSubmissions = async () => {
  for (;;) {
    const report = await Effect.runPromise(runtime.runSubmissionsOnce([task.id]));
    if (report.failures.length) throw new Error(JSON.stringify(report.failures));
    await delay(50);
  }
};

const handle = async request => {
  const { pathname } = new URL(request.url);
  if (pathname.endsWith('/flow')) {
    if (!process.env.FIXTURE_HOLD_FIRST_FLOW || heldDelivery) return flow(request);

    // The receiving host retains the HTTP delivery after the sender is killed.
    await new Promise(resolve => {
      releaseDelivery = resolve;
      heldDelivery = { outcome: 'pending' };
    });
    const response = await flow(request);
    heldDelivery = { outcome: 'handled', status: response.status };
    return response;
  }
  if (pathname.endsWith('/step')) return step(request);
  if (pathname === '/delayed-provider-create' && process.env.FIXTURE_DELAYED_PROVIDER) {
    const args = deserialize(Buffer.from(await request.arrayBuffer()));
    const entry = journal.read();
    if (args[1]?.eventType !== 'run_created' || args[0] !== entry?.creation[0]) {
      return new Response(null, { status: 400 });
    }
    const hold = outcome =>
      new Promise(resolve => {
        releaseProvider = resolve;
        delayedCreate = { runId: args[0], outcome };
      });
    const acceptFirst = process.env.FIXTURE_DELAYED_PROVIDER === 'after-acceptance';
    if (!acceptFirst) await hold('pending');
    try {
      await world.events.create(...args);
      if (acceptFirst) {
        await world.queue(...entry.dispatch);
        await hold('accepted-pending');
      }
      delayedCreate.outcome = 'created';
      return Response.json(delayedCreate);
    } catch (error) {
      if (error.name !== 'EntityConflictError') throw error;
      delayedCreate.outcome = 'conflict';
      return Response.json({ runId: args[0], reason: error.name }, { status: 409 });
    }
  }
  if (pathname === '/start') {
    const ref = await Effect.runPromise(runtime.start(task, undefined));
    const source = await Effect.runPromise(storage.loadSource(ref));
    return Response.json({ ...ref, workflowRunId: source.runtime.runId });
  }
  if (pathname === '/admit') {
    const { runId } = await request.json();
    const ref = { taskId: task.id, runId };
    if (crashPoint === 'recorded before send') {
      setWorld(journal.track(ref, { beforeSend: pauseAt(crashPoint) }));
    }
    if (crashPoint === 'recorded response lost') {
      setWorld(journal.track(ref, { afterAccept: pauseAt(crashPoint) }));
    }
    return Response.json(
      await Effect.runPromise(
        runtime.start(task, undefined, {
          runId,
          admission: { key: 'same-invocation', policy: 'skip-if-completed' },
        }),
      ),
    );
  }
  const ref = await request.json();
  if (pathname === '/start-submission-worker' && process.env.FIXTURE_ADAPTER_RECOVERY) {
    if (!pollingSubmissions) {
      pollingSubmissions = true;
      void pollSubmissions().catch(error => {
        console.error(error);
        process.exitCode = 1;
        server.close();
      });
    }
    return Response.json({ ok: true });
  }
  if (pathname === '/release-delayed-provider') {
    releaseProvider?.();
    return Response.json({ ok: true });
  }
  if (pathname === '/drain-local-queue' && process.env.FIXTURE_HOLD_FIRST_FLOW) {
    await world.close();
    return Response.json({ ok: true });
  }
  if (pathname === '/release-first-flow') {
    releaseDelivery?.();
    return Response.json({ ok: true });
  }
  if (pathname === '/recovery-gate') {
    releaseRecovery?.();
    return Response.json({ ok: true });
  }
  const pauseRecovery = async boundary => {
    recoveryState = boundary;
    if (process.env.FIXTURE_PAUSE_RECOVERY !== boundary) return;
    await new Promise(resolve => {
      releaseRecovery = resolve;
    });
    releaseRecovery = undefined;
  };
  if (pathname === '/recover-submission') {
    const recover = async lease => {
      const source = await Effect.runPromise(storage.loadSource(ref));
      if (source.runtime.runId)
        return Response.json({ task: ref, runId: source.runtime.runId, action: 'reused' });
      if (!journal.read() && (source.status !== 'queued' || source.runtime.submissionPending)) {
        return Response.json({ reason: 'submission_identity_unknown' }, { status: 409 });
      }
      await pauseRecovery('claimed');
      await lease?.assertOwned();
      const result = await journal.recover(
        ref,
        async runId => {
          const run = getRun(runId);
          return (await run.exists) ? run.status : undefined;
        },
        async trackedWorld => {
          const run = await start(workflow, [ref], { world: trackedWorld });
          return { runId: run.runId, action: 'dispatched' };
        },
        {
          beforeDispatch: async () => {
            await pauseRecovery('before dispatch');
            await lease?.assertOwned();
          },
          beforeEnqueue: async () => {
            await pauseRecovery('before enqueue');
            await lease?.assertOwned();
          },
          afterEnqueue: () => pauseRecovery('queue accepted'),
          ...(process.env.FIXTURE_LATE_PROVIDER_URL && { create: createThroughDelayedProvider }),
        },
      );
      const staleCandidate = process.env.FIXTURE_STALE_LINK_ID;
      if (!staleCandidate) await pauseRecovery('before linkage');
      if (lease) {
        const linker = staleCandidate
          ? createVercelWorkflowSubmission(
              {
                ...storage,
                updateIfStatus: (...args) =>
                  Effect.promise(() => pauseRecovery('before linkage')).pipe(
                    Effect.zipRight(storage.updateIfStatus(...args)),
                    Effect.tap(snapshot =>
                      Effect.sync(() => {
                        if (!snapshot) recoveryState = 'stale write rejected';
                      }),
                    ),
                  ),
              },
              6_000,
            )
          : postgresLease;
        const linked = await Effect.runPromise(
          linker.attach(lease.owner, staleCandidate ?? result.runId),
        );
        if (!linked) throw new SubmissionLeaseLost();
      } else {
        await Effect.runPromise(
          storage.attachRuntimeRef(ref, {
            name: 'vercel-workflow',
            runId: result.runId,
          }),
        );
      }
      return Response.json({ task: ref, ...result, acquiredAt: lease?.owner.acquiredAt });
    };
    const onContention = () => {
      recoveryState = 'contended';
    };
    return postgresLease
      ? withPostgresLease(ref, recover, onContention).catch(error => {
          if (error instanceof SubmissionLeaseLost) {
            return Response.json({ reason: 'submission_lease_lost' }, { status: 409 });
          }
          throw error;
        })
      : withSubmissionClaim(Number(process.env.FIXTURE_CLAIM_PORT), recover, onContention);
  }
  if (pathname === '/submission') {
    const source = await Effect.runPromise(storage.loadSource(ref));
    const { data } = await world.runs.list({ resolveData: 'none' });
    const hook = await world.hooks.getByToken(`restart:${ref.runId}`).catch(() => undefined);
    const recordedWorkflowRunId =
      source.runtime?.submissionJournal?.runId ?? journal.read()?.creation[0];
    const auditedRunId = ref.audit ? (source.runtime?.runId ?? recordedWorkflowRunId) : undefined;
    const countedRunId =
      auditedRunId ?? (delayedCreate?.outcome !== 'pending' ? delayedCreate?.runId : undefined);
    return Response.json({
      reachedBoundary,
      recoveryState,
      delayedCreate,
      heldDelivery,
      createdEvents: countedRunId
        ? (await world.events.list({ runId: countedRunId })).data.filter(
            event => event.eventType === 'run_created',
          ).length
        : undefined,
      lease:
        source.runtime?.executionLease && postgresLease
          ? {
              ...source.runtime.executionLease,
              expired:
                Date.parse(source.runtime.executionLease.expiresAt) <=
                (await Effect.runPromise(storage.readTimerClock())),
            }
          : undefined,
      recordedWorkflowRunId,
      task: { status: source.status, runtime: source.runtime, updatedAt: source.updatedAt },
      runs: data.map(run => ({ runId: run.runId, status: run.status })),
      hookReady: Boolean(hook),
    });
  }
  if (pathname === '/event') return Response.json(await acceptRaceEvent(ref.occurrenceId));
  if (pathname === '/event-deliveries')
    return Response.json(await taskHost.inspectRetainedDeliveries(ref));
  if (pathname === '/checkpoint') return inspectCheckpoint(ref);
  if (pathname === '/resume') {
    await resumeHook(`restart:${ref.runId}`, { resume: true });
    return Response.json({ ok: true });
  }
  if (pathname === '/result') {
    const source = await Effect.runPromise(storage.loadSource(ref));
    const providerRun = getRun(source.runtime.runId);
    const status = await providerRun.status;
    let failure;
    if (status === 'failed') {
      try {
        await providerRun.returnValue;
      } catch (error) {
        failure = String(error.cause ?? error);
      }
    }
    return Response.json({
      failure,
      taskError: source.error,
      task: await Effect.runPromise(runtime.getSnapshot(ref)),
      workflowRunId: providerRun.runId,
      status,
      result: status === 'completed' ? await providerRun.returnValue : undefined,
    });
  }
  return new Response(null, { status: 404 });
};
if (process.env.FIXTURE_DISPATCH_ONLY !== '1') await getWorld().start?.();
process.stdout.write(`ready ${origin}\n`);
