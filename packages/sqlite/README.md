# SQLite Task Storage

`@ontahi/sqlite/tasks` stores Ontahi Task runs and execution checkpoints in SQLite. The app
opens and closes the connection. This example uses `node:sqlite` on Node 24.

```ts
import { DatabaseSync } from 'node:sqlite';
import { inProcessTasks } from '@ontahi/core/runtime/server';
import { createSqliteTaskStorage } from '@ontahi/sqlite/tasks';

const database = new DatabaseSync('./tasks.sqlite');
database.exec('PRAGMA busy_timeout = 5000');

const taskStorage = createSqliteTaskStorage({ database });
const tasks = inProcessTasks({ storage: taskStorage });
// Pass tasks to ontahi({ ...options, tasks }).
```

The adapter uses synchronous prepared statements and SQLite JSON functions. It creates its own
tables on first use. Use a dedicated connection outside application-managed transactions.
Configure the file path, permissions, busy timeout, backups, and connection lifetime in the app.
The database holds private inputs and checkpoints as well as public snapshot data.

SQLite serializes admission, updates, and Interaction and Event-wait claims in write
transactions. To resume a waiting Interaction after restart, reopen the same database, register
the same Task definition, and use an explicit checkpointed execution. For local development,
run a single in-process executor against the file. A claim has one winner across connections.
Execution after a crash can replay a step. This package supplies Task Storage and relies on the
configured runtime for execution and resumption. It supplies no worker leases or cross-process
observation stream. Inspect the persisted snapshot to read the current state from another process.
