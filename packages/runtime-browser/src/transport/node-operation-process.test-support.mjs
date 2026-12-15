import { createExpressRuntimeProtocolHandler } from '@ontahi/runtime-express/runtime-protocol';
import express from 'express';

import {
  createEvaluationReceiver,
  openSubmissionGraph,
} from './node-operation-host.test-support.mjs';

process.once('message', ({ filename, credential, dropReply }) => {
  const storage = openSubmissionGraph(filename);
  const receiver = createEvaluationReceiver({
    graph: storage.graph,
    runtimeId: `process:${process.pid}`,
    onInvoke: execution => process.send({ ...execution, pid: process.pid }),
  });
  const denied = createEvaluationReceiver({ graph: storage.graph, admitEvaluation: false });
  const app = express();
  app.disable('x-powered-by');
  app.post(
    '/runtime',
    express.json(),
    (request, response, next) => {
      if (dropReply) {
        const json = response.json.bind(response);
        response.json = body => {
          if (body.body?.result?.ok === true) {
            // Only cut the connection after the dispatcher has received the committed result.
            response.destroy();
            return response;
          }
          return json(body);
        };
      }
      next();
    },
    createExpressRuntimeProtocolHandler({
      context: request => ({ admitted: request.get('authorization') === `Bearer ${credential}` }),
      dispatcher: (request, { admitted }, options) =>
        (admitted ? receiver : denied)(request, { requestId: request.id }, options),
    }),
  );
  const server = app.listen(0, '127.0.0.1', () => {
    process.send({ kind: 'ready', url: `http://127.0.0.1:${server.address().port}/runtime` });
  });
  process.once('disconnect', () => {
    server.closeAllConnections();
    server.close(() => storage.close());
  });
});
