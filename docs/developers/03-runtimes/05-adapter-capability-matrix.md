# Adapter Capability Matrix

Ontahí adapters implement explicit concerns, not technology logos. A provider package may contain
several implementations because one technology can satisfy several application needs. Each
implementation is selected independently, advertises its own guarantees, and must not imply a
shared transaction merely because another implementation uses the same infrastructure.

## Verified implementations

| Adapter              | Data Graph                                                                                           | Task Storage / execution                                                                                                      | Events                                                           | Host / transport                              |
| -------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------- |
| Core in-memory       | Complete reference execution, process-local state, compositional transaction unavailable             | In-memory Task Storage and native in-process executor; process-local observation                                              | Ephemeral live Event Runtime                                     | Transport-neutral Runtime Protocol receiver   |
| PostgreSQL           | Transactional SQL execution and compositional Data Graph transactions                                | Durable Task Storage and deferred PostgreSQL worker                                                                           | Retained occurrences and leased durable delivery                 | Not applicable                                |
| MySQL 8.4 / InnoDB   | Transactional SQL execution with documented driver/schema limits                                     | Durable Task Storage; native in-process execution composes separately                                                         | Retained occurrences and leased durable delivery                 | Not applicable                                |
| Supabase / PostgREST | Graph reads and focused invoker-rights mutation RPCs; no compositional transaction                   | Durable Task Storage and atomic Interaction/Event-wait claim RPCs; no native observation                                      | Not implemented                                                  | Not applicable                                |
| SQLite               | SQL graph reads, CRUD, upsert, direct, many-to-many and ordered Relation mutations, and transactions | Durable Task Storage with snapshot polling, conditional lease updates, and atomic admission and Interaction/Event-wait claims | Retained occurrences and leased durable delivery through polling | Not applicable                                |
| Express              | Uses the composed application runtime                                                                | Operation and Task observation host                                                                                           | Live browser subscription and authenticated Event ingress        | HTTP and WebSocket Runtime Protocol, Explorer |
| Next.js App Router   | Uses an injected receiver/dispatcher                                                                 | Operation and Runtime Protocol HTTP host                                                                                      | Authenticated Event ingress                                      | Fetch Runtime Protocol Route Handler          |
| Vercel Workflow      | Uses host-provided execution context                                                                 | Explicit execution with admission, Interaction resumption, and fenced cancellation                                            | Durable Event waits through an injected durable Event Runtime    | Not a general HTTP host                       |
| LangGraph            | Uses host-provided execution context                                                                 | Explicit execution with admission, Interaction resumption, renewable leases, and cancellation                                 | Durable Event waits through an injected durable Event Runtime    | Not a general HTTP host                       |

The matrix is descriptive, not additive. Installing `@ontahi/postgres` does not enable every column.
The host imports and configures `@ontahi/postgres`, `@ontahi/postgres/tasks`, and
`@ontahi/postgres/events` independently. MySQL follows the same shape.

## What counts as support

An adapter supports a concern when all of these are true:

1. it has a public package entrypoint;
2. its capabilities and limitations match runtime behavior;
3. it passes the shared behavioral conformance suite when one exists;
4. durable or concurrent claims have provider-backed evidence;
5. its physical schema, credentials, migrations, and lifecycle remain host-owned;
6. packed artifacts expose the documented entrypoint to an external consumer.

Using a compatible method name or backing technology is not enough. An adapter that cannot
preserve a required semantic guarantee rejects the capability instead of emulating it through a
race-prone read followed by a write.

## Concern boundaries

### Data Graph

Data Graph storage interprets portable Selections, Queries, Commands, Relations, and reflection.
The in-memory, PostgreSQL, MySQL, Supabase, and SQLite adapters implement different subsets.
PostgreSQL and MySQL can supply a transaction-scoped runtime; Supabase cannot share rollback across
separate PostgREST requests.

SQLite supports transaction-scoped reads and mutations, including relational Selections,
many-to-many membership, and ordered Relation commands. Relation-image Selections are read-only.
Many-to-many joins require single-field identities at both endpoints and reject composite identities.
Its `stream()` executes one query, emits each returned row separately, and completes. An empty
query emits no values. Root `observe()` samples the query and emits the initial result and
changed snapshots, including commits verified from a second connection. Intermediate results
can be coalesced between polls. Process-local Task observation belongs to the in-process Task
executor.

### Browser Data Graph

The [journal proof](../../../examples/gratitude-journal/test/sqlite-opfs.mjs) exercises
the same Domain Operations and tag Selections in these configurations:

| Configuration                              | Reopen committed writes                                                                              | Two tabs                                                                                                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| IndexedDB snapshots                        | Chromium verifies reusable tags, unlinking, and filtering after restart.                             | The SharedWorker configuration shares one snapshot runtime and refreshes both tabs after writes.                                                                   |
| SQLite WASM and OPFS, DedicatedWorker      | Chromium verifies reusable tags, unlinking, and SQL-backed filtering after restart.                  | One tab owns the OPFS pool in this configuration.                                                                                                                  |
| SQLite WASM and OPFS, SharedWorker ingress | Chromium verifies committed entries and tag links after restarting with the same profile and origin. | Two tabs share one SQLite connection at a time. Chromium verifies visibility in both directions and continued writes after the surviving tab reopens the database. |

The SQLite configurations use the same OPFS database. Open them separately because each
deployment needs exclusive access to its OPFS pool. The [topology diagram](08-execution-topology.md)
shows the Web Lock handoff between tabs and the worker and storage boundaries.

### Task Storage and Task Runtime

Task Storage owns private execution checkpoints and public Task snapshots. Core's shared
conformance suite covers duplicate and missing behavior, listing, actor scope, runtime recreation,
and exclusive Interaction and Event-wait claims. PostgreSQL, MySQL, Supabase, and SQLite pass that boundary
with conditional database writes or transactions. A Task Runtime is a separate executor choice and can use any
compatible Task Storage.

Task writes are not automatically atomic with Data Graph mutations or Event acceptance.

SQLite Task Storage polls committed snapshots across processes. Its conditional updates support
the LangGraph execution lease. A real-file test kills an active LangGraph process and a replacement
polls and resumes the same known Task run after lease expiry. This proof covers checkpoint recovery
without Event delivery. The native in-process executor still uses process-local observation and
its restart proof runs one active executor.

### Event Runtime

Core supplies the ephemeral reference runtime. PostgreSQL, MySQL, and SQLite pass the durable Event Runtime
conformance suite with retained occurrences, stable subscriptions, correlation matching, leased
claims, acknowledgement, release, stale-claim fencing, and restart recovery.

These SQL adapters do not advertise cursor replay, general history, deduplication, or atomic
Data Graph/Event publication. SQLite uses polling and a separate file-backed LangGraph proof
verifies late acceptance and acknowledgement across worker processes. Supabase Task Storage
can persist and atomically claim an Event-wait checkpoint; delivery requires a separately
configured durable Event Runtime.

### Hosts, ingress, and transport

Express and Next.js project Core contracts into framework-native HTTP boundaries. They do not own
application declarations or authorize requests by default. Express additionally owns the Node
WebSocket lifecycle required for Runtime Protocol observations. Event ingress is a separate,
default-deny route that gives the provider the unmodified native request for authentication and
normalization.

### External executors

Vercel Workflow and LangGraph adapt explicit Task execution while Task Storage remains the public
lifecycle authority. Provider workflow IDs, hooks, checkpoint commands, and interrupt payloads stay
private. Both support Interaction and retained Event waits with the required Task Storage and
Event Runtime.

### Durable execution configurations

| Configuration                                                                | Execution and recovery                                                                                                                                                                                                                                                              | Observation and cancellation                                                                                                                                                           |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| In-process with memory                                                       | Local Tasks and explicit checkpoints held in one process                                                                                                                                                                                                                            | Process-local snapshots and streams                                                                                                                                                    |
| In-process with SQLite                                                       | Persists explicit checkpoints and resumes pending Interactions after reopening the database. Concurrent claims have one winner.                                                                                                                                                     | Persisted snapshots are available through inspection. Live observation is process-local.                                                                                               |
| PostgreSQL worker with PostgreSQL Tasks and Events                           | Atomic admission, Interaction and retained Event resumption, one-shot timers and provider-idempotent retries, external-effect reconciliation, renewable lease and takeover                                                                                                          | Ordered PostgreSQL journal, worker cancellation and stale-write fencing                                                                                                                |
| Vercel Workflow with compatible Task Storage and Event Runtime               | Atomic admission, Interaction and retained Event resumption, one-shot timers, Event deadlines, and provider-idempotent retries. Local World covers restart and external-write recovery. The managed probe covers Workflow engine restart.                                           | Ordered streams with `observeSnapshots`. Active cancellation with `updateIfStatus`. The adapter exposes no worker lease takeover                                                       |
| LangGraph with PostgreSQL Task Storage and Events, and a SQLite checkpointer | Atomic admission, Interaction and retained Event waits, timers, Event deadlines, provider-idempotent retries, reconciliation, and renewable lease and takeover. Verified across process restart.                                                                                    | PostgreSQL-backed workers can poll retained Events without observers. Active cancellation revokes the lease.                                                                           |
| LangGraph with SQLite Task Storage and Events                                | A replacement worker resumes a known active run after lease expiry. It can also discover a parked Event wait and resume the original run from an occurrence accepted while the worker was offline. The restart proof uses a fresh in-memory LangGraph checkpointer in each process. | Cross-process Task snapshots by polling. The storage fences stale lease writes. Snapshot replay and autonomous discovery of arbitrary interrupted runs are outside the verified scope. |

MySQL, SQLite, and Supabase have Task Storage implementations. The execution configurations above have
their own capability requirements and evidence. DBOS, Restate and Temporal remain engine candidates. RabbitMQ, Redis/BullMQ and NATS JetStream
remain transport candidates.

See the [getting-started configurations](../02-core-concepts/09-durable-operations.md#configure-the-execution-runtime)
and the [executable evidence matrix](../../durable-operation-conformance.md) for the precise
guarantees tested on each stack.

## Compose concerns independently

One host can intentionally share infrastructure without coupling constructors:

```ts
const storage = createPostgresDataGraphStorage({ pool });
const taskStorage = createPostgresTaskStorage({ pool });
const eventRuntime = createPostgresEventRuntime({ pool });

const application = ontahi({
  storage,
  tasks: inProcessTasks({ storage: taskStorage }),
  eventRuntime,
  events,
  entities,
});
```

The same application could pair PostgreSQL graph storage with MySQL Task Storage, an in-memory
Event Runtime, or another conforming implementation. Shared infrastructure is an operational
choice. Cross-concern atomicity requires a separate explicit contract and is not inferred.

## Adapter-author checklist

Before claiming compatibility:

1. identify the exact Ontahí concern and public port;
2. implement only guarantees the provider can preserve;
3. expose a focused entrypoint and capability descriptor;
4. run the relevant provider-neutral conformance verifier;
5. add real-provider concurrency and restart tests for durable state;
6. document schema, migration, grant, RLS, cleanup, and observation ownership;
7. verify the packed package from a clean consumer;
8. record unsupported behavior as an explicit rejection or limitation.

This is the community extension boundary. An adapter may implement a database, queue, workflow
engine, transport, or UI projection without reimplementing the whole framework and without erasing
the provider's meaningful semantics.
