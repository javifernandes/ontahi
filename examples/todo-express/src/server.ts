import { Effect } from 'effect';

import { createTodoExpressServer } from './application.js';
import { todoEntityTasks } from './storage.js';

const port = Number.parseInt(process.env.PORT ?? '3001', 10);
const publicOrigin = process.env.TODO_PUBLIC_ORIGIN;

const { server } = createTodoExpressServer({
  ...(publicOrigin === undefined ? {} : { publicOrigin }),
});
if (todoEntityTasks) {
  const lifetime = new AbortController();
  server.once('close', () => lifetime.abort());
  void Effect.runPromise(todoEntityTasks.runWorker(), { signal: lifetime.signal }).catch(error => {
    if (!lifetime.signal.aborted) console.error('Todo Entity checkpoint worker failed.', error);
  });
}
server.listen(port, () => {
  process.stdout.write(`Ontahi todo example listening on http://localhost:${port}\n`);
});
