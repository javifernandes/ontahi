export async function queueAckProbe(ref: { taskId: string; runId: string }) {
  'use workflow';
  return continueRun(ref);
}

async function continueRun(ref: { taskId: string; runId: string }) {
  'use step';
  return { ...ref, execution: globalThis.crypto.randomUUID() };
}
