# SQLite adapters

## Task Storage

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
configured runtime for execution and resumption. `observeSnapshots()` reads committed Task
snapshots across processes, emitting the initial and changed snapshots at the configured
`observationPollMs` interval (default 100 ms). Intermediate updates can be coalesced.
SQLite provides atomic conditional updates for executors that manage leases. The LangGraph
restart test kills a worker mid-execution and has a replacement poll the known run and take
over from its persisted checkpoint after lease expiry. Steps can replay after a crash.

## Data Graph

`@ontahi/sqlite/data-graph` provides graph reads, Entity CRUD, upsert and
compositional transactions. The app creates the schema and owns the connection.

```ts
import { DatabaseSync } from 'node:sqlite';
import { field } from '@ontahi/core';
import { entity } from '@ontahi/core/entity';
import { ontahi } from '@ontahi/core/runtime/server';
import { createSqliteDataGraphStorage } from '@ontahi/sqlite/data-graph';

const database = new DatabaseSync('./exercise.sqlite');
database.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, title TEXT NOT NULL);
`);

const Note = entity('Note', { id: field.id(), title: field.string() });
const storage = createSqliteDataGraphStorage({ database });
const application = ontahi({ storage, entities: [Note] });
```

The adapter reuses SQL naming and parameterized reads, including projections, counts, ordering,
nested relations and exact-one reads. It supports insert, bulk insert, update and delete, with
returned rows and exact-one mutation guards. Upsert accepts a single record or a batch with an
explicit conflict target backed by a SQLite primary key or unique constraint. Merge updates the
conflicting row, while ignore preserves it. A failed row rolls back the entire batch.
The conformance suite uses file-backed
`node:sqlite` on Node 24. Supply SQLite 3.35 or newer for `RETURNING` and explicit null ordering.
Store booleans as integer 0 or 1 and JSON as text. Scalar predicates accept strings, finite
numbers, booleans and null. Schemas, indexes and migrations are app-owned.

Data Graph round-trip tests cover text (including IDs and enums), safe integers, fractional
numbers, booleans, JSON objects and arrays, nullable values, and References stored through
their scalar identity. JSON fields use JavaScript JSON serialization. The adapter rejects
non-finite numbers, `bigint`, `undefined`, `Date` instances, binary values, and plain objects
or arrays when passed as scalar SQL parameters. On reads it rejects BLOB values, booleans
outside 0 and 1, and JSON columns with non-text or malformed content. Data Graph exposes
these conversion failures as `execution_failed` with the original error in `cause`.

Data Graph transactions use `BEGIN IMMEDIATE` and protect operations on the same adapter
connection. Use a dedicated connection, distinct from Task Storage, even when both use the same
file. A transaction groups its Data Graph commands and can roll them back together.

Across connections, SQLite arbitrates writers. The host configures `busy_timeout` on each
connection. The adapter surfaces `SQLITE_BUSY` as `execution_failed` with the original driver
error in `cause` and leaves retries to the caller. With `node:sqlite`, the tested busy errors
have `cause.errcode === 5`. If `BEGIN IMMEDIATE` is busy, the transaction callback never runs.
In rollback-journal mode, a reader can block `COMMIT`. In that case the adapter rolls back the
transaction before returning the error. Once the lock is released, the caller can retry the
whole transaction. Any side effects outside SQLite are outside that rollback.

Direct Reference Fields support link and unlink, including conditional assignments, exact deltas,
participant constraints, and count limits. These commands share the same transaction and command
savepoints as CRUD.

Many-to-many Relations use a mapped join table with a unique constraint on the endpoint pair
and single-field endpoint identities. Link checks participant constraints, and both link and
unlink return only changed edges. Every explicit endpoint Ref must resolve to exactly one row.

Ordered Relations require a mapped position column and a required inverse Reference Field.
Positions must be distinct integers within each owner, with room for temporary positive
positions during renumbering. Use an owner-plus-position unique constraint for that invariant.
A move returns previous and new neighbors and can fail or skip on a stale positional precondition.

Data Graph reads support relational Selections, including filtering through a mapped
many-to-many Relation. SQLite evaluates membership in a parameterized SQL `EXISTS`
predicate, so a row reachable through multiple matching edges appears once. Graph Read v2
applies the declared policies to the source, intermediate, and target Selections. For a
category filter on tags, an index on `tags(category, id)` and a composite index on the two
join-table endpoints support indexed lookups. Relation-image Selections are read-only. Data Graph and Task Storage have separate transaction boundaries.

## Local runtime guarantees

- **Data Graph observation.** `stream()` emits the rows of one query and then completes.
  `observe()` at the root runtime emits the initial result array, then polls and emits
  changed snapshots. Set `observationIntervalMs` on storage or runtime creation (default
  250 ms). Reads share the connection lock with adapter-managed transactions. Committed
  changes from a second connection appear on a subsequent read. Polling can coalesce changes
  between reads, and a read error ends the subscription. Cancel subscriptions before closing
  the connection. Change history and replay are unavailable.
- **Task observation.** The in-process executor publishes a process-local Task projection.
  SQLite Task Storage also offers cross-process snapshot polling. LangGraph uses that stream
  for explicit Tasks and uses conditional updates to fence writes from stale lease holders.
  The native in-process executor's restart proof covers a checkpointed Interaction with a
  single active executor.
- **Events.** Compose `@ontahi/sqlite/events` with Task Storage to retain occurrences and
  deliver them to waiting Tasks across worker restarts. Data Graph commits, Task checkpoint
  updates, and Event acceptance have separate transaction boundaries.

## Durable Event Runtime

```ts
import { DatabaseSync } from 'node:sqlite';
import { createSqliteEventRuntime } from '@ontahi/sqlite/events';

const database = new DatabaseSync('./runtime.sqlite');
database.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
const eventRuntime = createSqliteEventRuntime({ database });
// Pass eventRuntime to ontahi({ ...options, eventRuntime }).
```

The adapter initializes its Event tables on the host-owned connection. It retains accepted
occurrences and matches subscriptions by Event identity, version, and correlation. Leased
deliveries support acknowledgement, release, delayed retries, terminal failure, and inspection.
A worker can poll registered Tasks with LangGraph's `runEventsOnce()`. The file-backed proof
kills a worker parked on an Event wait, publishes after the worker exits, and verifies that a
replacement discovers the wait, acknowledges the matching occurrence, and completes the
same Task run. Timeout continuations and atomic graph publication are separate concerns.
Live subscriptions and cursor replay are unavailable.

See the [Adapter Capability Matrix](../../docs/developers/03-runtimes/05-adapter-capability-matrix.md)
for the separate storage, execution, and delivery contracts.
