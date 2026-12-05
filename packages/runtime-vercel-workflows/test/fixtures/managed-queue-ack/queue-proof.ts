import { deserialize, serialize } from 'node:v8';
import { getRun, start } from 'workflow/api';
import { getWorld } from 'workflow/runtime';
import manifest from './manifest.json';

const descriptor = Object.assign(async () => {}, {
  workflowId: manifest.workflows['workflows/probe.ts'].queueAckProbe.workflowId,
});

const actions = async (body: any) => {
  const world = getWorld();
  if (body.action === 'prepare') {
    const journal: any = {};
    const unsubmitted = new Error('journal prepared');
    await start(descriptor, [body.ref] as never, {
      world: {
        ...world,
        events: {
          ...world.events,
          async create(...args: any[]) {
            journal.creation = args;
            throw unsubmitted;
          },
        } as typeof world.events,
        async queue(...args: any[]) {
          journal.dispatch = args;
          throw unsubmitted;
        },
      },
    }).catch(error => {
      if (error !== unsubmitted) throw error;
    });
    if (journal.creation?.[0] !== journal.dispatch?.[1]?.runId) {
      throw new Error('Reserved Workflow IDs differ');
    }
    return {
      world: process.env.WORKFLOW_TARGET_WORLD,
      deployment: await world.getDeploymentId(),
      runId: journal.creation[0],
      journal: serialize(journal).toString('base64'),
    };
  }
  const journal = body.journal && deserialize(Buffer.from(body.journal, 'base64'));
  if (body.action === 'send') {
    const [id, creation, options] = journal.creation;
    await world.events.create(id, creation, options);
    const [name, message, queueOptions] = journal.dispatch;
    await world.queue(name, message, { ...queueOptions, delaySeconds: 70 });
    console.info('ontahi-queue-proof queue accepted', id);
    // Fault injection at the caller boundary: acceptance succeeded, but its receipt is withheld.
    return { acknowledgment: 'intentionally withheld' };
  }
  const runId = journal?.creation[0] ?? body.runId;
  const run = getRun(runId);
  if (body.action === 'retry') {
    const status = await run.status;
    if (status !== 'pending') return { action: 'already-started', runId, status };
    const [name, message, queueOptions] = journal.dispatch;
    const second = await world.queue(name, message, queueOptions);
    return { action: 'enqueued', runId, status, messageId: second.messageId };
  }
  if (body.action === 'inspect') {
    const status = await run.status;
    const events = (await world.events.list({ runId })).data.map(event => event.eventType);
    const { data } = await world.runs.list({
      workflowName: descriptor.workflowId,
      resolveData: 'none',
    });
    return {
      status,
      runs: data.map(candidate => candidate.runId),
      events,
      result: status === 'completed' ? await run.returnValue : undefined,
    };
  }
  throw new Error('Unknown probe action');
};

export default async (req: any, res: any) => {
  if (
    !process.env.QUEUE_PROOF_KEY ||
    req.headers.authorization !== `Bearer ${process.env.QUEUE_PROOF_KEY}`
  ) {
    return res.status(404).end();
  }
  try {
    const result = await actions(typeof req.body === 'string' ? JSON.parse(req.body) : req.body);
    return res.status(result.acknowledgment ? 503 : 200).json(result);
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: String(error) });
  }
};
