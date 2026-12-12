import { parentPort, threadId, workerData } from 'node:worker_threads';

import { serveMessagePort } from '@ontahi/runtime-browser';

import {
  createEvaluationReceiver,
  openSubmissionGraph,
} from './node-operation-host.test-support.mjs';

const storage = openSubmissionGraph(workerData.filename);
const dispatch = createEvaluationReceiver({
  graph: storage.graph,
  onInvoke: () => {
    parentPort.postMessage({ threadId });
    if (workerData.hold) return new Promise(() => {});
  },
});
serveMessagePort(workerData.port, request => dispatch(request, undefined));
workerData.port.once('close', storage.close);
