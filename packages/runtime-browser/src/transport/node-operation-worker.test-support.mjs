import { parentPort, threadId, workerData } from 'node:worker_threads';

import { serveMessagePort } from '@ontahi/runtime-browser';

import {
  createEvaluationReceiver,
  openSubmissionGraph,
} from './node-operation-host.test-support.mjs';

const storage = openSubmissionGraph(workerData.filename);
const dispatch = createEvaluationReceiver({
  graph: storage.graph,
  admitEvaluation: workerData.admitEvaluation,
  onInvoke: execution => {
    parentPort.postMessage({ ...execution, threadId });
    if (workerData.hold) return new Promise(() => {});
  },
});
serveMessagePort(workerData.port, request => dispatch(request, { requestId: request.id }));
workerData.port.once('close', storage.close);
