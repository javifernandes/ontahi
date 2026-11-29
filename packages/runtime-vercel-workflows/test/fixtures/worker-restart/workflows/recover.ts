import { createHook, FatalError, sleep } from 'workflow';

type RunRef = { taskId: string; runId: string };

export async function recover(ref: RunRef) {
  'use workflow';

  await checkpoint(ref);
  const hook = createHook({ token: `restart:${ref.runId}` });
  await hook;
  return restore(ref);
}

export async function recoverTimer(ref: RunRef) {
  'use workflow';

  const dueAtMs = await parkTimer(ref);
  await sleep(new Date(dueAtMs));
  return restoreTimer(ref, dueAtMs);
}

async function parkTimer(ref: RunRef): Promise<number> {
  'use step';

  const { writeTimerCheckpoint } = await import('../task-host.mjs');
  return writeTimerCheckpoint(ref);
}

async function restoreTimer(ref: RunRef, dueAtMs: number) {
  'use step';

  const { restoreTimerCheckpoint } = await import('../task-host.mjs');
  try {
    return await restoreTimerCheckpoint(ref, dueAtMs);
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'reason' in error &&
      error.reason === 'task_effect_retry_exhausted'
    ) {
      throw new FatalError(JSON.stringify(error));
    }
    throw error;
  }
}

export async function recoverEventRace(ref: RunRef) {
  'use workflow';

  for (;;) {
    const poll = await pollEvent(ref);
    if (poll.kind === 'completed') return poll.result;
    if (poll.kind === 'stopped') return undefined;
    await sleep('1s');
  }
}

async function pollEvent(ref: RunRef) {
  'use step';

  const { pollRaceEvent } = await import('../task-host.mjs');
  return pollRaceEvent(ref);
}

async function checkpoint(ref: RunRef) {
  'use step';

  const { writeCheckpoint } = await import('../task-host.mjs');
  await writeCheckpoint(ref);
}

async function restore(ref: RunRef) {
  'use step';

  const { restoreCheckpoint } = await import('../task-host.mjs');
  return restoreCheckpoint(ref);
}
