import { resume } from '../host.cjs';

type TaskRef = { taskId: string; runId: string };

export async function queueAckProbe(ref: TaskRef) {
  'use workflow';
  return continueRun(ref);
}

async function continueRun(ref: TaskRef) {
  'use step';
  return resume(ref);
}
