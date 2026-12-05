import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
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

  const recover = async (
    ref,
    lookupStatus,
    submit,
    { beforeDispatch, beforeEnqueue, afterEnqueue, create } = {},
  ) => {
    const entry = read();
    if (!entry) return submit(track(ref));
    if (entry.ref.taskId !== ref.taskId || entry.ref.runId !== ref.runId) {
      throw new Error('Submission belongs to a different Task.');
    }
    const [runId] = entry.creation;
    const resumeExisting = async status => {
      if (status !== 'pending') return { runId, action: 'linked' };
      await beforeEnqueue?.();
      await enqueue(...entry.dispatch);
      await afterEnqueue?.();
      return { runId, action: 'enqueued' };
    };
    const status = await lookupStatus(runId);
    if (status !== undefined) return resumeExisting(status);

    await beforeDispatch?.();
    if (create) {
      const created = await create(entry.creation);
      if (!created) {
        const existingStatus = await lookupStatus(runId);
        if (existingStatus === undefined) throw new Error('Workflow conflict has no matching run.');
        return resumeExisting(existingStatus);
      }
    } else {
      await createEvent(...entry.creation);
    }
    await beforeEnqueue?.();
    await enqueue(...entry.dispatch);
    await afterEnqueue?.();
    return { runId, action: 'dispatched' };
  };

  return { track, recover, read };
};

// Local fixture claim. The OS releases the loopback listener when its owner dies.
export const withSubmissionClaim = async (port, recover, onContention) => {
  const signal = AbortSignal.timeout(15_000);
  const claim = createServer(socket => socket.destroy());
  const listen = () =>
    new Promise((resolve, reject) => {
      const onError = error => {
        claim.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        claim.off('error', onError);
        resolve();
      };
      claim.once('error', onError);
      claim.once('listening', onListening);
      claim.listen(port, '127.0.0.1');
    });

  for (;;) {
    try {
      await listen();
      break;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      onContention();
      await delay(20, undefined, { signal });
    }
  }

  try {
    return await recover();
  } finally {
    await new Promise((resolve, reject) =>
      claim.close(error => (error ? reject(error) : resolve())),
    );
  }
};
