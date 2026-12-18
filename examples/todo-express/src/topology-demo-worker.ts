import { parentPort, threadId } from 'node:worker_threads';

import { query } from '@ontahi/core';
import {
  isRuntimeProtocolError,
  RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY,
  runtimeProtocolError,
} from '@ontahi/core/runtime/protocol';
import { serveNodeWorker } from '@ontahi/runtime-browser/node';
import { Effect } from 'effect';

import { createTodoExpressRuntime, type TodoProtocolContext } from './application.js';
import { createTodoDataGraphRuntime } from './storage.js';
import { TodoList } from './todo.js';

if (!parentPort) throw new Error('Todo topology worker needs a parent port.');
const port = parentPort;
const runtime = createTodoExpressRuntime({}, false, commit =>
  port.postMessage({ kind: 'todo-graph-commit', commit }),
);
await Effect.runPromise(createTodoDataGraphRuntime().run(query(TodoList).limit(1), undefined));

serveNodeWorker(
  async (request, options) => {
    // The private parent port accepts only the ingress context projected by the backend.
    const context = options?.transportOptions as TodoProtocolContext | undefined;
    if (!context)
      return runtimeProtocolError('dispatch_unavailable', 'Missing Todo ingress context.', request);
    const response = await runtime.runtimeProtocol.dispatcher(request, context, options);
    if (
      isRuntimeProtocolError(response) ||
      !request.accepts?.includes(RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY)
    )
      return response;
    return {
      ...response,
      metadata: {
        ...response.metadata,
        placement: { observedRuntimeId: `node-worker:${threadId}` },
      },
    };
  },
  undefined,
  { forwardContext: true },
);
