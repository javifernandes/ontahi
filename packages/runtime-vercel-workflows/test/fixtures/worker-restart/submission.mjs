import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { deserialize, serialize } from 'node:v8';

// Isolated Local World probe. Persist the SDK's exact create and enqueue arguments before
// forwarding either call, so retries keep its run ID and the input encoded for that ID.
export const createSubmissionJournal = world => {
  const path = 'workflow-submission.bin';
  const createEvent = world.events.create.bind(world.events);
  const enqueue = world.queue.bind(world);
  const read = () => (existsSync(path) ? deserialize(readFileSync(path)) : undefined);

  const track = (ref, { beforeSend, afterAccept } = {}) => {
    let creation;
    let dispatch;
    let release;
    let reject;
    const recorded = new Promise((resolve, fail) => {
      release = resolve;
      reject = fail;
    });
    const record = () => {
      if (!creation || !dispatch) return;
      try {
        if (creation[0] !== dispatch[1].runId) throw new Error('Workflow identity mismatch.');
        writeFileSync(`${path}.new`, serialize({ ref, creation, dispatch }));
        renameSync(`${path}.new`, path);
        release();
      } catch (error) {
        reject(error);
      }
    };
    return {
      ...world,
      events: {
        ...world.events,
        create: async (...args) => {
          if (args[1].eventType !== 'run_created') return createEvent(...args);
          creation = args;
          record();
          await recorded;
          await beforeSend?.();
          const accepted = await createEvent(...args);
          await afterAccept?.();
          return accepted;
        },
      },
      queue: async (...args) => {
        if (!args[1].runInput) return enqueue(...args);
        dispatch = args;
        record();
        await recorded;
        await beforeSend?.();
        return enqueue(...args);
      },
    };
  };

  const recover = async (ref, exists, submit) => {
    const entry = read();
    if (!entry) return submit(track(ref));
    if (entry.ref.taskId !== ref.taskId || entry.ref.runId !== ref.runId) {
      throw new Error('Submission belongs to a different Task.');
    }
    const [runId] = entry.creation;
    if (await exists(runId)) return { runId, action: 'linked' };

    await createEvent(...entry.creation);
    await enqueue(...entry.dispatch);
    return { runId, action: 'dispatched' };
  };

  return { track, recover, read };
};

// Fixture-only mutual exclusion for the single persisted submission in this directory.
export const withSubmissionClaim = async (recover, onContention) => {
  const lock = 'workflow-submission.lock';
  const signal = AbortSignal.timeout(15_000);
  let claim;
  while (!claim) {
    claim = await open(lock, 'wx').catch(error => {
      if (error.code !== 'EEXIST') throw error;
      onContention();
    });
    if (!claim) await delay(20, undefined, { signal });
  }
  try {
    return await recover();
  } finally {
    await claim.close();
    await unlink(lock);
  }
};
