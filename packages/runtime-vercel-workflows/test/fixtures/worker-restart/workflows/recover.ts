import { createHook, FatalError, sleep } from 'workflow';

type Timer = { id: string; dueAtMs: number };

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

  const timer = await parkTimer(ref);
  await sleep(new Date(timer.dueAtMs));
  return restoreTimer(ref, timer);
}

async function parkTimer(ref: RunRef): Promise<Timer> {
  'use step';

  const { writeTimerCheckpoint } = await import('../task-host.mjs');
  return writeTimerCheckpoint(ref);
}

async function restoreTimer(ref: RunRef, timer: Timer) {
  'use step';

  const { restoreTimerCheckpoint } = await import('../task-host.mjs');
  try {
    return await restoreTimerCheckpoint(ref, timer);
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

  return pollUntilEventSettles(ref);
}

async function pollUntilEventSettles(ref: RunRef): Promise<unknown> {
  const poll = await pollEvent(ref);
  if (poll.kind === 'completed') return poll.result;
  if (poll.kind === 'stopped') return undefined;
  await sleep('1s');
  return pollUntilEventSettles(ref);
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
