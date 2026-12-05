import { Effect } from 'effect';
import { getRun } from 'workflow/api';
import { getWorld, setWorld } from 'workflow/runtime';
import { createVercelWorkflowTaskRuntime } from '@ontahi/runtime-vercel-workflows/runtime';
import { initialize, pool, storage, task } from './host.js';
import manifest from './manifest.json';

const workflow = Object.assign(async () => {}, {
  workflowId: manifest.workflows['workflows/probe.ts'].queueAckProbe.workflowId,
});
const opts = {
  taskRunStore: storage,
  resolveWorkflow: () => workflow,
  submissionRecovery: true,
  submissionLeaseMs: 7_000,
};
const admission = { key: 'managed-postgres-queue-ack', policy: 'skip-if-completed' as const };

async function action(body: any) {
  if (body.kind === 'init') {
    await initialize();
    return { ok: true };
  }
  const listWorkflowIds = async () =>
    (
      await getWorld().runs.list({
        workflowName: workflow.workflowId,
        resolveData: 'none',
      })
    ).data.map(run => run.runId);
  if (body.kind === 'baseline') return { runs: await listWorkflowIds() };
  const runtime = createVercelWorkflowTaskRuntime(opts);
  const ref = { taskId: task.id, runId: body.runId };
  if (body.kind === 'send') {
    const world = getWorld();
    const queue = world.queue.bind(world);
    setWorld({
      ...world,
      async queue(name, payload, options) {
        const receipt = await queue(name, payload, { ...options, delaySeconds: 75 });
        console.info(
          'ontahi-managed-pg initial queue accepted',
          'runId' in payload ? payload.runId : '',
          receipt.messageId,
        );
        await pool.query('INSERT INTO queue_receipt_audit (run_id, message_id) VALUES ($1, $2)', [
          ref.runId,
          receipt.messageId,
        ]);
        process.kill(process.pid, 'SIGKILL');
        return receipt;
      },
    });
    return Effect.runPromise(runtime.start(task, undefined, { ...ref, admission }));
  }
  if (body.kind === 'poll') {
    return Effect.runPromise(runtime.runSubmissionsOnce!([task.id]));
  }
  if (body.kind === 'readmission') {
    return Effect.runPromise(
      runtime.start(task, undefined, { runId: 'different-proposal', admission }),
    );
  }
  if (body.kind === 'inspect') {
    const source = await Effect.runPromise(storage.loadSource(ref));
    const workflowId = source.runtime?.runId ?? source.runtime?.submissionJournal?.runId;
    const { rows } = await pool.query(
      'SELECT count(*)::int AS count FROM continuation_audit WHERE run_id = $1',
      [ref.runId],
    );
    const world = getWorld();
    return {
      task: {
        runId: source.runId,
        status: source.status,
        attached: source.runtime?.runId,
        journal: source.runtime?.submissionJournal?.runId,
        lease: source.runtime?.executionLease?.expiresAt,
        result: source.result,
      },
      workflowId,
      count: rows[0].count,
      receipts: (
        await pool.query('SELECT message_id FROM queue_receipt_audit WHERE run_id = $1', [
          ref.runId,
        ])
      ).rows,
      runs: await listWorkflowIds(),
      status: workflowId && (await getRun(workflowId).status),
      events:
        workflowId &&
        (await world.events.list({ runId: workflowId })).data.map(event => event.eventType),
    };
  }
  throw new Error('Unknown action');
}

export default async (req: any, res: any) => {
  if (
    !process.env.QUEUE_PROOF_KEY ||
    req.headers.authorization !== `Bearer ${process.env.QUEUE_PROOF_KEY}`
  ) {
    return res.status(404).end();
  }
  try {
    return res
      .status(200)
      .json(await action(typeof req.body === 'string' ? JSON.parse(req.body) : req.body));
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: String(error) });
  }
};
