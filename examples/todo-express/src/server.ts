import { Effect, Schedule } from 'effect';

import { createTodoExpressServer } from './application.js';
import { todoTaskWorker } from './graph.js';

const port = Number.parseInt(process.env.PORT ?? '3001', 10);
const publicOrigin = process.env.TODO_PUBLIC_ORIGIN;

const { server, close } = createTodoExpressServer({
  ...(publicOrigin === undefined ? {} : { publicOrigin }),
});
if (todoTaskWorker) {
  const lifetime = new AbortController();
  server.once('close', () => lifetime.abort());
  const polling = todoTaskWorker.pipe(
    Effect.retry({
      schedule: Schedule.exponential('250 millis').pipe(Schedule.intersect(Schedule.recurs(5))),
      while: error =>
        error.reason === 'task_run_store_failed' || error.reason === 'task_event_store_failed',
    }),
  );
  void Effect.runPromise(polling, { signal: lifetime.signal }).catch(async error => {
    if (lifetime.signal.aborted) return;
    console.error('Todo Entity checkpoint worker failed. Closing the server.', error);
    process.exitCode = 1;
    await close().catch(closeError => console.error('Todo server cleanup failed.', closeError));
  });
}
server.listen(port, () => {
  const address = server.address();
  const listeningPort = typeof address === 'object' && address ? address.port : port;
  process.stdout.write(`Ontahi todo example listening on http://localhost:${listeningPort}\n`);
});
