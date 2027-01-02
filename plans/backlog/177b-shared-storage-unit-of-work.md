# 177b. Shared Storage and UnitOfWork

Status: backlog

Canonical ID: `ontahi://plans/177b-shared-storage-unit-of-work`

## Question

Can application Entities and framework records such as Task runs, Event occurrences, and
deliveries use one Storage API and participate in the same explicit UnitOfWork? The SQLite
composition proof in [plan 177](../current/177-sqlite-data-graph-and-local-runtime.md) shares
one file across adapters with independent transactions. The design question applies across
Ontahí persistence providers.

## First proof when resumed

- Model the relevant framework records as Entities. Preserve private checkpoints, guarded
  claims, lease fencing, and the required indexes.
- Commit an application graph write and retained Event acceptance in one UnitOfWork.
  A forced rollback must leave neither record, and delivery may begin only after commit.
- Document the capabilities required of a storage provider and the recovery boundary for
  Task execution and external effects.

Resume the [browser SQLite pilot](../current/177a-sqlite-browser-data-graph.md) before this work.

[Graph Storage Topology and Partitioning](../research/142n-graph-storage-topology-and-partitioning.md)
will use the shared contract to test whether composition can place Task Entities alongside
domain Entities or give them a dedicated storage binding while preserving recovery semantics.

## Execution Entity checkpoint

The first persistence probe models a private `DurableOperationExecution` Entity. It carries
the Operation ID, run identity, lifecycle state, the current executor and lease deadline,
a fencing epoch, a checkpoint and a result. The Entity lives in the ordinary Data Graph
storage. The runtime owns the transition rules and authorizes inspection separately.

| Guarantee             | Entity transition                                                                                                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exclusive admission   | The primary key, claimable state, expected epoch and expired deadline are predicates of one update. Zero changed rows means the caller did not acquire the execution.                              |
| Recoverable ownership | A successful claim assigns an executor and deadline and advances the epoch. The returned row includes the previous checkpoint.                                                                     |
| Fenced writes         | Checkpoint and completion updates require a running execution, a matching owner and epoch, and a live deadline. Reusing an executor identity after a restart still invalidates the previous epoch. |

The [shared SQL contract](../../packages/sql/src/data-graph/durable-execution-transition.test-support.ts)
runs through the ordinary Entity mutation API in
[SQLite](../../packages/sqlite/src/data-graph/durable-execution-entity.integration.test.ts)
and [PostgreSQL](../../packages/postgres/src/data-graph/durable-execution-entity.integration.test.ts).
Each adapter uses two connections. Both contenders start with the same expected epoch.
The test observes one winner, rejects completion at expiry, recovers the checkpoint,
and rejects stale writes after recovery. SQLite retries transient writer contention.

A **lease** is permission to advance a run until its deadline. The **fence** is the
persisted epoch, advanced on every successful claim. The storage checks it when writing,
so a delayed executor cannot advance a run after a replacement acquires it.

The current API uses `mutateEntity(Execution).updateSelection(selection.toAst(), values)`.
The selection targets a unique identity, and the mutation delta reports whether the
transition applied. The caller supplies the expected epoch and a sampled time. The proof
does not establish clock agreement between hosts or evaluate expiry against a clock at
the instant the database applies the write.

A future single-Entity transition API could accept a typed reference, a `when`
predicate, and a `set` expression evaluated against the matched row. An explicit
storage-clock expression could give expiry and renewal a common time source.
That would be a new contract covering clock semantics and expression support across
adapters. The current proof needs neither expression-valued assignments nor a new
Task-specific storage API.

Indexing, atomic run creation, idempotent admission, renewal, retained Events,
and external effect reconciliation remain follow-up cases.

### Exclusive work on a published Document

The [shared reindexing probe](../../packages/sql/src/data-graph/document-index-lease.test-support.ts)
invokes `ReindexDocument.reindex({ documentId })` on two runtime-bound Entity graphs.
The Document stays published and the lease lives alongside the search projection.
The first Operation suspends during index calculation. The second reports `busy`
before expiry and acquires the replacement lease at expiry. While the second lease
is still held, the first Operation resumes and reports `superseded`. The second
publishes the projection and releases its lease in one guarded update.

This layout makes the fence enforceable because the protected write targets the
same row that holds the lease. A separate lease record and projection would need
a transaction that makes the fence check and publication atomic. An external
destination needs its own fence enforcement or a guarded publication boundary.

`mutateEntity` builds the guarded storage commands under the named Operation.
The computation runs between two writes. The tested caller uses the runtime-bound
graph API. The shared clock and suspended index builders are fixtures.

The execution-record probe uses the same conditional-write contract for a different
resource. The lease protects an in-flight execution from competing executors and
guards checkpoints and completion. The Document probe uses the lease to protect
one projection without changing the Document lifecycle. The production durable
executor still uses TaskStorage. Moving it to Entity-backed persistence requires
porting its storage responsibilities, including renewal, waits and recovery.

### Running a Durable Operation with an Entity-backed checkpoint

The [shared runner probe](../../packages/sql/src/data-graph/entity-backed-durable-operation.test-support.ts)
invokes `EntityBackedJob.prepareReport` as a Durable Operation on a composed app. The
existing runner stores the execution source and checkpoint in a private
`DurableOperationRun` Entity through a test TaskStorage adapter. SQLite stores
the source as JSON text and PostgreSQL uses JSONB. Both use the same Entity fields
and mutation predicates.

Two hosts share this record. The first finishes `prepare` and persists a checkpoint
before blocking in `finish`. After the lease expires, the second resumes at
`finish` using the persisted draft. The first attempts its completion while the
second owns the run and receives `task_worker_lease_lost`. The second commits the
only result. The test controls lease time and claim scheduling and exercises the
runner's normal checkpoint loop. Production TaskStorage bindings, discovery and
renewal, waits and compatibility migration remain separate work.

### Initial TaskStorage capability audit

Keep the TaskStorage interface as the runner boundary while moving persistence underneath it.
The following inventory describes the [current contract](../../packages/core/src/runtime/server/tasks/types.ts)
and distinguishes tested behavior from implementation candidates.

| TaskStorage methods or worker responsibility                              | Existing Entity and storage primitives                                                                                                                                                                                             | Work remaining                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create`, `loadSource`, `get`, `getSnapshot`                              | Create and read by a unique identity. Reuse the existing snapshot projection. The runner probe exercises creation and private source loading.                                                                                      | Preserve the `(taskId, runId)` identity and missing/duplicate failures. Exercise public snapshot projection without leaking the private checkpoint.                                                                                                                                                        |
| `listRecent`, `listRecentForActor`, `listBySubject`                       | Filter, order and bound regular queries.                                                                                                                                                                                           | Give actor and subject filter keys typed fields and indexes. Preserve actor matching, optional status filters and the existing list projection.                                                                                                                                                            |
| `update`, `attachRuntimeRef`, `updateIfStatus`                            | Apply the existing patch rules. Use a guarded single-row update with status and revision or with the worker's fence. The runner probe covers fenced checkpoint and completion writes.                                              | Protect read–merge–write against lost updates even within one lease. A revision guards the snapshot; an epoch guards ownership. Match expected runtime identity and preserve live/available lease semantics where consumers require them.                                                                  |
| `beginExecution`                                                          | Read the execution ordinal and conditionally write the next value, using CAS and retry.                                                                                                                                            | Preserve a monotonic attempt ordinal under contention and the worker fence where present. The attempt ordinal counts attempts; it need not equal the lease epoch.                                                                                                                                          |
| `claimInteraction`, `claimEvent`, `claimTimer`, `cancelEvent`             | Guard by run identity, waiting status and the exact pending wait identity. In the same update replace or clear the checkpoint and change status. Use typed wait kind and ID fields, or read the checkpoint and guard its revision. | Exercise concurrent responses and cancellation, stale IDs and the provider's lease policy. Consuming a retained Event and advancing the run can cross a second storage boundary. That transaction is part of the UnitOfWork investigation.                                                                 |
| `listRunnableSubmissions`, `listRunnableTimers`, `listRunnableEventWaits` | Query typed scheduling fields such as runtime, task ID, status, wait kind, deadline and lease expiry. Order and bound candidate reads.                                                                                             | Preserve each provider's eligibility rules and query indexes. Treat selection as discovery and recheck eligibility in the claim. Tests must cover paging past candidates lost to another worker and recovery of provider submissions.                                                                      |
| `admit`                                                                   | The database can enforce unique admission identities and the graph supports transactions. A separate admission Entity could point to the selected run and change with run creation in a single transaction.                        | This design is unproven. Define conflict retry and prove admission policy across competing transactions, terminal states and ambiguous effects. Existing SQLite uses an admission table and PostgreSQL uses partial uniqueness. The current generic create API has no portable conflict-selection command. |
| `readTimerClock`                                                          | A host callback supplies a clock for the selected deployment. The probe uses injected time.                                                                                                                                        | PostgreSQL evaluates expiry and due times against database time. A time sample from the host is insufficient for parity when hosts disagree or claims queue. Preserve the provider clock path until an alternative is demonstrated.                                                                        |
| `observeSnapshots`                                                        | Read current snapshots repeatedly and deduplicate as the SQLite store does.                                                                                                                                                        | PostgreSQL keeps retained, ordered transitions in a journal. Polling the latest Entity can skip intermediate states. Equivalent observation needs a journal captured with writes, a resume cursor and an initial snapshot boundary.                                                                        |
| Worker claim, renewal and release                                         | Guard a known run by status, deadline and epoch; renew and release with the same fence. This is partly outside TaskStorage today.                                                                                                  | The probe covers claim and fenced writes. Production PostgreSQL also uses database time, `SKIP LOCKED`, heartbeats and release. Compare indexed candidate discovery plus compare-and-set against that behavior under contention before replacing the worker.                                               |

**First migration cut.** Build an opt-in Entity-backed implementation of the existing
TaskStorage contract for a scoped SQLite host with explicit checkpoints. Start with
new runs and a known run reference. Implement create and load, snapshot and list
projection, revision-guarded patching, and epoch-guarded claim, checkpoint and terminal
writes. Exercise the normal application invocation, reopen the host against the same
file, and have a second executor recover while the stale executor attempts completion.
Use the existing runner and storage conformance cases applicable to the supported
profile. Keep unsupported capability paths explicit and keep existing persisted runs
on their current binding. Validate operation-level behavior on PostgreSQL with the
shared fixture before considering a production provider switch.

This is a storage substitution for a bounded profile. Defer automated queue discovery,
admission, external-provider handoffs, cross-store waits and ordered observation to
separate parity cases. Add a generic storage API only when a parity case exposes a
missing guarantee that cannot be expressed with existing primitives or a provider
binding.

### Opt-in SQL bindings

`createSqliteEntityTasks({ database })` returns the default Graph storage, a server-only
execution Entity, the existing `TaskConfig` and checkpoint drivers for known references
and candidate discovery.
Mount its storage and execution Entity with the application's other Entities:

```ts
const durable = createSqliteEntityTasks({ database });
const app = ontahi({
  storage: durable.storage,
  entities: [durable.entity, Job],
  tasks: durable.tasks,
});
```

The [shared adapter](../../packages/sql/src/tasks/entity-storage.ts) uses the existing
Graph runtime for indexed queries, transaction-scoped reads and conditional writes.
Every change advances a revision. A patch compares the revision it read and reloads
and retries on a write conflict. A checkpoint or completion patch also checks the
worker's owner, epoch and lease deadline. The epoch changes when another worker
claims the execution. Comparing the revision in the write makes the read/merge/write
safe with PostgreSQL's read-committed transactions, where a prior read alone cannot
exclude a concurrent writer. SQLite also retains its serialized writer transaction.

`createPostgresEntityTasks({ pool })` returns the same composition shape after
initializing the schema. The bindings own table and index creation and map SQL data
types. SQLite stores the execution source as JSON text. PostgreSQL uses JSONB and
maps unique-key conflicts to the existing duplicate run failure. SQLite adds the
revision column when reopening a database created by the earlier opt-in binding.

Both profiles use an injected host clock. The one-shot drivers use a fixed lease,
and the worker loop renews while the checkpoint is running. The existing production
PostgreSQL worker uses database time. Database-time expiry and clock skew are outside
this profile.

The [shared recovery test](../../packages/sql/src/tasks/entity-storage-restart.test-support.ts)
opens a second application only after the first host commits its checkpoint.
Both bindings run the TaskStorage persistence contract and the same recovery scenario.
The PostgreSQL suite additionally checks concurrent creation and merged progress
updates through independent pools. Existing TaskStorage bindings and their rows keep
their current path. The opt-in profile now includes admission and ordered
observation; legacy row migration remains a follow-up.

### Finding recoverable checkpoints

`runNextCheckpoint()` scans queued runs, expired running runs and due timers in
creation order. It reads bounded pages with a stable cursor and skips other waits
and operations that the host does not have registered. Candidate discovery has no authority to execute a
run. The existing claim rechecks the row and compares its revision before advancing
the epoch. A competing claim can win between the read and write, in which case the
driver continues scanning. Each tick executes at most one checkpoint continuation
and returns its run reference.

The shared restart test includes more than a page of older runs belonging to an
unregistered Operation. A second host opens storage after the first checkpoint
was written, finds no eligible registered execution before expiration, then finds
the correct execution without being given its reference. The first still receives
the lost-lease failure if it tries to confirm late. The database filters lifecycle,
lease eligibility and creation time. Registered Operation and checkpoint eligibility
are checked in the adapter for this profile.

### Worker loop and lease renewal

A host can run the same opt-in worker against SQLite or PostgreSQL:

```ts
await Effect.runPromise(durable.runWorker({ pollIntervalMs: 100 }), {
  signal: shutdown.signal,
});
```

The worker polls when idle and drives one run at a time. While a checkpoint is
active, it renews roughly every third of the lease duration. The renewal checks
the run identity, owner, epoch and live deadline. It advances the storage
revision without changing the epoch. Renewal and checkpoint writes are serialized
within the attempt. SQLite retries transient writer contention at the transaction
boundary. Losing the lease interrupts the attempt and returns the worker to
polling. Other failures are surfaced to the host.

Finishing or parking a run releases its lease with the checkpoint update.
Interrupting the worker stops renewal and leaves the last deadline persisted,
so another host waits for expiry and then advances the epoch on takeover.
The shared integration scenario runs both workers, extends the first deadline
twice, verifies that the contender cannot take over, interrupts the first worker
and verifies recovery from the persisted checkpoint after the last deadline.
The interruption simulates a crash; it does not kill a separate OS process.

### Durable Interaction and timer waits

Interaction waits use the existing public response path. The execution Entity stores the
pending interaction inside its checkpoint. A guarded patch consumes it and persists the
decision. A replay for the same interaction ID can return the existing snapshot but cannot
replace the accepted decision. The shared integration test parks a real Durable Operation,
responds from two independently opened hosts and verifies that the saved decision reaches
exactly one continuation.

For timers, the adapter projects the checkpoint deadline onto an indexed field of the
same execution Entity. On a due timer the worker atomically claims the lease, changes
the state to running and replaces the pending timer with a resumable checkpoint. Its
revision guards the observed timer while the epoch fences the owner. No separate timer
Entity or generic storage capability is needed. The shared test races two hosts, stops
the winner after consuming the timer, and recovers the continuation after lease expiry
without parking the original timer again. Both SQLite and PostgreSQL use the same test
and continue to use the host clock.

### Retained Event consumption in one transaction

Opt in with `retainedEvents: true` on either SQL binding. Mount the returned Event
runtime as `eventRuntime` and register the Event declarations on the application.
The worker claims the waiting execution, updates its checkpoint with the occurrence,
acknowledges the delivery and deactivates the subscription in one transaction. It runs
the continuation only after commit. The committed checkpoint records that delivery
settlement already happened, so a worker recovering it can continue without settling
the delivery again.

SQLite shares the Graph writer transaction with a scoped Event runtime on its
connection. PostgreSQL binds both runtimes to the same checked-out client and
transaction. Standalone Event runtimes continue to own their existing transaction
boundaries. This proof covers consumption and checkpoint advancement. The publication path below starts from an
application Operation rather than a retained delivery.

The [shared rollback test](../../packages/sql/src/tasks/entity-storage-waits.test-support.ts)
forces a database failure at subscription deactivation, after the execution update
and delivery acknowledgement have both run. On another connection the execution
still waits, the delivery is pending and its attempt count is unchanged. After the
fault is removed, competing hosts consume it once. The continuation reads the
committed checkpoint and acknowledged delivery from the other connection before
it completes.

### Atomic publication from a business Operation

The paired SQL binding exposes a transaction-scoped Event acceptance path when
configured with `retainedEvents: true`. Mount its `eventRuntime` alongside its
Graph storage and declare the Event in the application. Author the transaction
with the existing `operation.atomic` and explicitly yield publication in its body:

```ts
*run({ id }) {
  yield* orders.insert({ id }).run();
  yield* publishEventAtomically(OrderPlaced.emit({ orderId: id }));
  return { id };
}
```

`publishEventAtomically` validates the emission against the application's registered
declarations. It requires an active Graph transaction paired with that exact Event
runtime. SQLite accepts on the Graph writer's connection. PostgreSQL accepts on the
Graph transaction's checked-out client. The occurrence and durable delivery rows
are written before the same commit as the business row. PostgreSQL queues
in-memory notifications until after commit; retained delivery becomes visible
after commit in both adapters. Existing Event intents keep their current behavior.

The [shared publication test](../../packages/sql/src/tasks/atomic-event-publication.test-support.ts)
checks a successful order, rejection after the Event was accepted, and a database
failure during Event insertion that can see the uncommitted business row. A separate
connection verifies the business state and delivery rows. A late subscription
checks that failed Operations leave no occurrence to backfill. The test also
rejects publication against an unpaired runtime and verifies post-commit visibility
from a PostgreSQL live subscriber.

### Idempotent admission

The same TaskStorage admission contract now works on the SQLite and PostgreSQL
Entity bindings. The adapter registers a private admission Entity in the default
storage. Its unique identity is the Operation ID, admission policy and existing
scoped key. It points at one execution. A transaction inserts or conditionally
replaces that identity and creates the execution together. PostgreSQL retries a
unique or revision conflict against the committed winner. SQLite also serializes
writers. A rejected execution insert rolls back the admission change.

The shared test invokes real Durable Operations from independent hosts. Both
policies converge on one active execution; `skip-if-completed` returns the
completed run and `reuse-running` can select a new one after completion. A failed
or cancelled run with an ambiguous effect outcome remains associated with its
key for reconciliation. This index only covers runs admitted by the Entity-backed
binding. Legacy bindings still accept their own keys.

### Ordered observation

The adapter writes a projected Task snapshot into a private journal Entity in
the same transaction as its public state transition. Lease claims and renewals
can advance the concurrency revision without adding a snapshot. Each observed
transition has a separate, consecutive observation sequence. The stream reads
the initial snapshot and its cursor from one committed execution row, then
polls later journal entries in order. This preserves intermediate states when
several changes commit before the next poll.

The journal retains the latest 256 transitions per execution. A live observer
whose cursor falls behind that window receives
`task_observation_history_unavailable`. Reconnecting starts from the current
snapshot. The test pauses an observer on one host while another commits more
than a page of progress and lifecycle changes, checks ordering and that private
input and checkpoint are absent, then exercises retention and reconnection.

### Remaining parity before switching bindings

The remaining migration work includes preserving run references and admission keys
from the existing stores and deciding which nonterminal runs can be transferred.
A cutover has to avoid both bindings admitting the same key or driving the same
execution. Provider-specific runtime handoffs, database-clock lease parity and
performance under contention remain unverified. Additional adapters can reuse
these contracts without changing how an application declares a Durable Operation.

### Legacy binding cutover pilot

The [shared cutover scenario](../../packages/sql/src/tasks/entity-storage-migration.test-support.ts)
uses disposable databases. One Operation namespace moves in a native SQL
transaction. The pilot preserves `(taskId, runId)`, stored inputs, checkpoints
and results, and the current run for each admission key. SQLite copies the
legacy admission pointers. PostgreSQL derives them from the legacy run rows,
preferring the eligible run when a key has historical executions.

The cutover first serializes with legacy writers. SQLite opens a writer
transaction and PostgreSQL locks the legacy run table against competing writes and row locks.
The pilot refuses a live lease, even when it already has a checkpoint. After
the old worker stops and its lease is released or expired, the transaction copies
the runs and admission mappings, retires the source rows, and enables a database
fence against stale legacy starts in that namespace. A forced failure at source
retirement rolls back the copied state and the fence together. Repeating a
committed cutover is a no-op. The verification races the legacy and Entity
drivers afterward: only the Entity driver can reclaim the moved run, without
repeating its preparatory step. PostgreSQL uses its existing deferred worker;
SQLite uses the existing TaskStorage conditional lease update and checkpoint runner.

This pilot moves the source rows only in test databases. A deployment migration
still needs a supported way to route the Operation namespace to the destination,
quiesce workers whose leases are not tracked, and retain or archive observation
history. Existing bindings and schemas are untouched in production.

#### Cutover with a pending retained Event

The same pilot can now move a waiting run when both bindings use the same retained
Event store. It preserves the run identity, wait ID, correlation and admission key.
The existing subscription and delivery rows stay in place. The cutover guards the
source Task lease and refuses a wait with an in-flight or settled delivery, or a
checkpoint that already represents an Event continuation.

In the shared test the legacy worker parks the run and registers its subscription.
A correlated Event arrives before migration. A failed source retirement rolls back
the move and leaves the original delivery pending. After a successful cutover only
the Entity worker claims the run and applies the existing atomic Event-consumption
path. The original delivery ID reaches acknowledged state at attempt one and the
continuation runs once, with the same occurrence ID. A separate claimed delivery
verifies that the pilot refuses to transfer an in-flight acknowledgement.

### MySQL binding

`createMysqlEntityTasks({ pool, retainedEvents: true })` binds the same
Entity task model on MySQL 8.4. Its integration test reuses the shared TaskStorage,
admission, observation, checkpoint recovery, renewal, Interaction, Timer and
retained Event fixtures. It also exercises atomic business writes and Event
publication using the shared rollback fixture.

MySQL owns the InnoDB schema, binary collation for exact identity comparisons,
indexed identifier widths, and translation of `ER_DUP_ENTRY`. Conditional writes
use the existing MySQL Entity mutation runtime. The retained Events profile
uses the Event writer lock before opening a transaction and keeps it until
commit or rollback. This serializes graph write transactions on that profile,
including ones that publish no Event. Live delivery follows commit. The
Entity task state machine and fencing rules are shared.

The MySQL cutover exercises the same two migration fixtures as SQLite and
PostgreSQL. Legacy MySQL TaskStorage provides the source run and checkpoint
rows. The test harness supplies the admission mappings and a cooperative
worker with persisted leases because the legacy binding lacks those features.
InnoDB commits the copied runs, admission mappings, source retirement and
namespace fence together. A trigger gates legacy inserts on the namespace row.
The retained Event stays in the existing Event tables, and row locks guard
its delivery during cutover. The destination acknowledges the original
delivery once. This harness runs against test databases and assumes all source
workers participate in its lease protocol.

### Follow-through after the SQL checkpoint

| Slice  | Goal                                                                                 | Closure                                                                                                                                                                                                                                                                                                                                                               |
| ------ | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 177b.1 | Exercise the shared contract on remaining persistence adapters. Start with Supabase. | Each durable-capable adapter passes the shared admission, observation, recovery, fencing, waits and atomic Event tests. For Supabase, prove the required transaction boundary through the configured server-side connection or RPC path. For IndexedDB, prove recovery and fencing with separate browser hosts and a transaction spanning the required object stores. |
| 177b.2 | Use the generic binding in every app and example that runs Durable Operations.       | Inventory each composition and migrate it, starting with Todo Express on SQL and Gratitude Journal on IndexedDB. Run the existing host and browser restart demos against the new binding. Verify an upgrade of existing runs per storage with preserved refs, admission keys and pending deliveries.                                                                  |
| 177b.3 | Retire redundant Task persistence paths after adoption.                              | Check all callers, including external execution adapters such as LangGraph and Vercel Workflows. Validate that the configured Entity storage preserves execution identity and observable status where Ontahí owns those records. Document the supported rollout and compatibility window before retiring legacy bindings.                                             |

#### 177b.1 Supabase server connection

The [PostgreSQL and PostgREST proof](../../packages/postgres/src/tasks/entity-storage.postgrest.integration.test.ts)
reuses the Entity binding over a private PostgreSQL schema in the same database. A dedicated
server role executes the shared retained Event contract. A forced error after acknowledgement
rolls back the checkpoint and delivery together. A second binding takes over and consumes
the original delivery once. PostgREST still applies its own role and row-level policies to
public reads and cannot address the runtime schema.

The server connection is the transaction boundary for this composition. The existing
Supabase/PostgREST adapter retains its per-request semantics. Migration of existing runs
stays in 177b.2.

#### 177b.1 Retained Event settlement over PostgREST

The [PostgREST integration proof](../../packages/supabase/src/tasks/task-run-store.postgrest.integration.test.ts)
starts with a waiting execution and a pending delivery. It verifies acquisition and renewal
through HTTP, takeover after expiry, and fencing of the previous worker. Two requests compete
for the delivery and only one claims it. An invoker-rights RPC advances the checkpoint and
acknowledges that delivery under the current execution lease. A forced acknowledgement failure
reverts both writes. A retry settles the original delivery with the same attempt and resume
metadata. The test compares the persisted resume metadata with Core's
`createTaskEventResume` contract and checks that RLS hides unrelated runs.

The shared runtime already owns task dispatch, checkpoint semantics, Event resume metadata
and observation semantics. SQL adapters with a checked-out connection can execute its guarded
reads and writes inside a shared transaction callback. PostgREST needs a bounded command per
atomic state change. Preserve the same observable semantics and conformance cases. Keep the
SQL conditions, row locks, server time and invoker policies at the database boundary. Once
publication and observation complete the proof, compare the resulting commands against the
direct SQL binding before promoting a shared persistence interface.

#### 177b.1 Publication and observation over PostgREST

The same proof starts with a waiting run and publishes a retained Event together with an
application write in one invoker-rights RPC. It uses waiting runs as existing subscriptions.
A trigger fails delivery insertion after the order and occurrence were inserted. Neither row
survives. A successful retry creates one visible delivery and the hidden run receives none.
The proof then consumes the Event and completes the execution through its current lease.

The observer opens with a committed snapshot and its cursor, then reads pages in sequence
order. A settlement that rolls back leaves no observation row. A reader can retry a page
from the same cursor, catch up on two committed transitions, and detect a missing retained
sequence. The fixture uses single-entry pages to exercise the cursor boundary. Direct SQL
uses the same baseline, ordered pages, and gap rule behind its Effect stream.

| Shared primitive                          | Direct SQL binding                                                                                                                | PostgREST boundary                                                                                                                                                                                             |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Acquire or renew execution ownership      | Guarded Entity update using status, lease deadline, owner and epoch.                                                              | RPC evaluates the same predicates using database time. The host owns the worker's authorization.                                                                                                               |
| Persist a checkpoint or settle a wait     | Apply the transition under the current lease. Changes to the delivery, checkpoint and observation use the checked-out connection. | One command per transition with explicit execution revision and fencing values. SQL owns the locks and atomic writes.                                                                                          |
| Open observations and read after a cursor | Read the committed snapshot and sequence, then read ascending journal pages.                                                      | Same read shapes over HTTP. Core can share cursor progression, reconnect behavior and the gap failure independently of transport.                                                                              |
| Accept an Event in a business transaction | The Operation runs its writes and Event acceptance inside a transaction supplied by the graph runtime.                            | A host-owned business RPC includes the Event write and fan-out in its database transaction. A portable helper can define Event acceptance semantics, while the RPC owns the business write and its privileges. |

#### Shared checkpoint persistence contract

The experimental `CheckpointPersistence` contract names three worker-scoped commands.
`claim(ref)` obtains a fence and, for a matching retained Event, moves the checkpoint and
acknowledges the delivery in the same transaction. `renew(ref, lease)` extends only a live,
matching fence. `write(ref, lease, changes)` updates the checkpoint or outcome under that
fence. The acquired lease belongs to the adapter instance. A worker cannot use a previous
epoch to write after another worker recovers the run. A write omits `checkpoint` to preserve
it and sends `checkpoint: null` to clear it, including across JSON.

The direct worker uses these methods on `createEntityTasks`, so the PostgreSQL integration
runs the production transaction and mutation path. The PostgREST fixture implements the
same type with HTTP calls. Its claim RPC wraps acquisition, delivery claim and settlement
in a single database transaction. If settlement fails, it rolls back both claims as well as
the checkpoint. The [shared scenario](../../packages/sql/src/tasks/checkpoint-persistence.test-support.ts)
drives both implementations through renewal, takeover, stale writes, and Event settlement
with fault injection. The HTTP fixture implements the checkpoint and completion writes
exercised by the shared case.

Keep observer cursor reads and application-owned atomic Event publication as separate
capabilities. General interactive Graph transactions remain available to adapters that
can provide a pinned connection or equivalent execution boundary.

The Supabase worker now uses `CheckpointPersistence` over PostgREST and shares the fenced
execution and heartbeat driver with direct SQL. The conformance scenario calls the same
persistence instance used by that worker. A separate end-to-end case uses two worker
instances to discover and finish a queued run and resume a retained Event once, without a
PostgreSQL client in either worker. Fenced reads before each step prevent an old worker
from dispatching another step after takeover.

The [installable migration](../../packages/supabase/migrations/001-checkpoint-worker.sql)
provides default RPCs and separates producer and worker privileges. The host binds trusted
identities to those roles and keeps the checkpoint schema private. The
[clean database proof](../../packages/supabase/src/tasks/checkpoint-worker.migration.integration.test.ts)
uses only PostgREST for admission, execution, retained Event recovery, and outcome inspection.
The worker migration also installs database-clock Timer claims and atomic Interaction responses. The same clean
database proof parks both waits from real checkpoints, then competes for their
continuations through PostgREST. The host authorizes each Interaction response
before submitting it with producer credentials.
Subscription registration and backfill, Event timeouts, retention, complete
discovery pagination, and a supported rollout remain follow-ups.

#### 177b.2 Supabase legacy wait migration pilot

The [pilot migration](../../packages/supabase/migrations/003-legacy-checkpoint-pilot.sql)
moves a Task run waiting on an Interaction through one operator-only PostgREST RPC.
It preserves the ref and checkpoint, retires the locked legacy row atomically, and
rejects late legacy writes. The clean database proof creates the wait with the previous
TaskStorage and resumes it through the new worker. The
[Event extension](../../packages/supabase/migrations/004-legacy-event-checkpoint-pilot.sql)
also transfers one never-claimed retained delivery from the default PostgreSQL Event
tables. The test preserves the run ref, rejects an in-flight delivery without
retiring the old run, and verifies exclusive consumption of the original occurrence
through PostgREST. The same pilot migrates Timers and preserves the original deadline and ref, retires the legacy run, and uses the same
database-clock claim as newly parked Timers. The PostgREST proof checks discovery
and claims before and after the deadline. Migrating active runs and admission keys
remains open.

#### 177b.1 IndexedDB Entity checkpoint recovery

The browser binding uses the same Entity projections and fenced checkpoint persistence
as the SQL hosts. It keeps a versioned Entity graph in a dedicated IndexedDB namespace.
The host executes graph commands against a private copy, then checks the revision and
writes the new graph in one IndexedDB transaction. The shared lease driver retries a
conflict by reading the latest Entity state. A newer epoch rejects writes from a former
owner even if that owner still sees its earlier clock.

The [Chromium proof](../../packages/runtime-browser/src/tasks/indexed-db-entity-tasks.browser.integration.mjs)
opens independent tabs, parks a running checkpoint in one tab, recovers it at lease
expiry in the other, and verifies that the first tab cannot complete it. It reloads the
second tab and reads the original ref and committed outcome. The proof admits an explicit
Task directly and exercises the portable checkpoint-step contract. The Journal composition below uses the same binding.
The snapshot format gives the namespace one conflict boundary. Measure contention before choosing a per-Entity layout.

The IndexedDB worker loop also reuses fenced renewal from the SQL hosts. In the Chromium
proof, the owner holds a checkpoint step open and renews across two deadlines. The
contender sees the same owner and epoch and cannot claim after either superseded deadline.
Closing the owner tab leaves the last committed deadline in IndexedDB. The contender
resumes only when that lease expires and completes from the saved checkpoint.

A Timer transition saves the continuation and deadline with the waiting status, and releases
the lease in the same write. Another tab can discover the waiting run only when the Timer
is due. The shared claim consumes the Timer and assigns the next execution lease atomically.
The Chromium proof closes the tab that parked the run, verifies both discovery and direct
claim fail before the deadline, and resumes the same ref from the saved checkpoint at the
deadline. An invalid Timer instant records a failed run without scheduling a wait.

Interaction waits persist the prompt and continuation and release the execution lease.
The responding browser host checks the Task actor and validates the response against
the pending Interaction. The shared conditional claim commits one response and makes
the same run runnable. A worker then acquires the next lease and receives the saved
response in the checkpoint step. The Chromium proof races different approval decisions
across tabs and verifies that only the committed response reaches the continuation.

Retained Task Events use Entity records for accepted occurrences and per-wait consumption.
The pending checkpoint defines the subscription. The worker matches by Event version
and correlation, then commits the resume checkpoint, the new lease, and the consumption
record in one IndexedDB transaction. The Chromium proof aborts the transaction after
both changes have been staged, verifies that the wait is intact and the Event remains
unconsumed, then races two tabs for the same continuation.

The IndexedDB binding also exposes `transaction(({ graph, publishEventAtomically }) => …)`
for business writes that publish a retained Event. Both use the same staged graph and
one revision-checked commit. The Chromium proof pauses after staging both changes and
verifies that the other tab sees neither. A failed transaction leaves both absent and
the Task waiting. A failed graph write or publication aborts the transaction even if the
callback handles the error. A successful transaction makes both visible, and the second tab can
resume from the committed Event. Conflicts surface to the caller without replaying its
business logic. Live Event subscriptions remain a follow-up.

#### 177b.2 Gratitude Journal Entity binding pilot

The Journal's opt-in IndexedDB Entity mode admits `JournalSummary.generate` as an
explicit Durable Operation through the existing browser Runtime Protocol. The worker
saves the entry count before a demo Timer and publishes the summary using the run ID
as its Entity identity. The [two-tab Journal proof](../../examples/gratitude-journal/test/entity-durable-indexed-db.mjs)
closes the initiating tab, adds a gratitude in the remaining tab, and checks that the
same run publishes the original checkpointed count. The Entity mode starts with a fresh
demo database. Existing demo data remains accessible in its original modes. Adoption
as the default remains open.

#### 177b.2 Gratitude Journal SQLite WASM and OPFS pilot

The opt-in `storage=sqlite-entities` profile keeps the Journal graph and execution
Entities on the same SQLite WASM connection backed by OPFS. It uses the SQLite
Entity schema and the same browser checkpoint worker and Operation as the IndexedDB
profile. A Web Lock elects the tab that owns the SQLite worker, while the SharedWorker
relays Runtime Protocol requests from the other tabs.

The [Chromium restart proof](../../examples/gratitude-journal/test/entity-durable-opfs.mjs)
parks a summary on a Timer, changes the Journal count, closes the browser with all tabs,
and reopens the same profile. A new runtime completes the original execution and saves
one summary with the checkpointed count. The profile starts from a separate demo database.

#### 177b.2 Todo Express PostgreSQL and MySQL Entity binding pilot

Todo Express uses the configured SQL Entity binding by default on PostgreSQL and MySQL
for the Todo graph, execution records, and retained Events. The shared PostgreSQL and MySQL export
proof admits `TodoList.export` through Express, parks it on a retained Event, and
closes the worker connection. Fresh workers race to continue the saved checkpoint.
The original reference completes once. `TodoList.completeAll` still runs inline
in the host with its run recorded in the shared storage.

Applications with existing Todo runs can select `TODO_TASK_STORAGE=legacy` to finish them.
Demo databases can start clean. External executor adoption remains open.

#### 177b.3 LangGraph compatibility proof

The [Todo Express restart proof](../../examples/todo-express/src/langgraph-entity-restart.integration.test.ts)
stores an approval checkpoint for `TodoItem.deleteFromNamedList` in PostgreSQL Entities.
A replacement LangGraph host with an empty provider checkpointer rebuilds its thread from
the saved Task checkpoint. Two hosts race to approve the same run. The original ref completes
and the observation journal contains one completion. Entity Task storage uses its revision
guard for LangGraph's conditional execution ownership updates.

The [LangGraph restart suite](../../packages/runtime-langgraph/src/event-restart.integration.test.ts)
also runs against PostgreSQL Entities with LangGraph's own SQLite checkpointer. It kills the
original process while parked, starts competing replacement processes, and observes the same
ref complete with one continuation. The Timer waits until its deadline. The Event case accepts
a duplicate callback and records one acknowledged delivery.

The Entity binding exposes `pollEventDeadline` when it has transactional retained Events.
The poller holds the execution row while it settles delivery and saves the winning
continuation. The PostgreSQL process restart proof covers a matching Event received before
the deadline and a matching Event received too late. Competing replacement hosts complete
the original ref with one continuation in either case.

Todo Express's SQL LangGraph profile uses the Entity binding by default. Its host runs the
LangGraph Timer and retained Event pollers. The [Express restart integration](../../examples/todo-express/src/sql-durable-export.integration.test.ts)
starts an export over Runtime Protocol, replaces the process, and posts the callback twice.
The original ref completes and the delivery is acknowledged once on PostgreSQL and MySQL.
Existing SQL TaskStorage runs can still use `TODO_TASK_STORAGE=legacy`.

#### 177b.3 Vercel Workflow submission recovery proof

[The local Workflow SDK restart proof](../../packages/runtime-vercel-workflows/src/worker-restart.integration.test.ts)
uses PostgreSQL Entities to store a pending submission and its provider run ID.
The replacement host discovers the submission after the owner lease expires. The
proof kills the owner before provider creation and after queue acceptance. Both
cases complete the original Task ref with one provider run. In the queue case,
delivering the original message as well as the retry produces one continuation.

The same process-level fixture also kills the host while the Workflow is parked on a
Timer or a retained PostgreSQL Event. The replacement completes the original Task ref
and provider run with one continuation. The Timer resumes at or after its deadline.
The Event case publishes two occurrences after restart and checks that PostgreSQL
acknowledges only the occurrence used by the continuation.

The PostgreSQL Entities restart proof also covers Events with a deadline. An
independent ingress host publishes the Event while the execution host is down.
The replacement starts after the deadline in both cases. An Event published in
time wins and is acknowledged once. An Event published after the deadline leaves
the timeout as the winner, with zero acknowledged deliveries. Both runs preserve
the same workflow, task, and run IDs and execute exactly one continuation.

### Naming at the boundary

Use **Durable Operation Execution** for the user-visible execution of an Operation, with
`DurableOperationExecutionRef` as a candidate name for its public handle. Keep
`TaskRunRef` as the existing contract until a compatibility migration is designed.
The public handle carries identity and supports observation. Persistence fields such
as the owner, deadline and epoch remain private.

The runtime already has directly defined Tasks through `defineTask`. Keep that vocabulary
for the lower-level execution abstraction while evaluating which consumers still require
it. The probe tests an execution record for a Durable Operation and leaves the general
Task taxonomy open.
