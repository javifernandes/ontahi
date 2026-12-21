import { Effect, Schedule } from 'effect';

import { createTodoExpressServer } from './application.js';
import { todoEntityTasks } from './storage.js';

const port = Number.parseInt(process.env.PORT ?? '3001', 10);
const publicOrigin = process.env.TODO_PUBLIC_ORIGIN;

const { server, close } = createTodoExpressServer({
  ...(publicOrigin === undefined ? {} : { publicOrigin }),
});
if (todoEntityTasks) {
  const lifetime = new AbortController();
  server.once('close', () => lifetime.abort());
  const polling = todoEntityTasks.runWorker().pipe(
    Effect.retry({
      schedule: Schedule.exponential('250 millis').pipe(Schedule.intersect(Schedule.recurs(5))),
      while: error => error.reason === 'task_run_store_failed',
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
  process.stdout.write(`Ontahi todo example listening on http://localhost:${port}\n`);
});
