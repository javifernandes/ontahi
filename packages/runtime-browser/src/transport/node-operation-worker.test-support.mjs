import { parentPort, threadId } from 'node:worker_threads';

import { nodeWorkerData, serveNodeWorker } from '@ontahi/runtime-browser/node';

import {
  createEvaluationReceiver,
  openSubmissionGraph,
} from './node-operation-host.test-support.mjs';

const data = nodeWorkerData();
const storage = openSubmissionGraph(data.filename);
const dispatch = createEvaluationReceiver({
  graph: storage.graph,
  runtimeId: `thread:${threadId}`,
  admitEvaluation: data.admitEvaluation,
  onInvoke: execution => {
    parentPort.postMessage({ ...execution, threadId });
    if (data.hold) return new Promise(() => {});
  },
});
serveNodeWorker(request => dispatch(request, { requestId: request.id }), storage.close);
