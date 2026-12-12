# 177. SQLite Data Graph and Local Runtime

Status: current

Canonical ID: `ontahi://plans/177-sqlite-data-graph-and-local-runtime`

## Context

`@ontahi/sqlite/tasks` persists Task runs and checkpoints for local apps. Its release is independent
of this plan. Wollok.ia can adopt Task Storage while OpenCode owns its own transcript and the app
keeps its existing workspace data. The next goal is to run a representative Ontahí app with
persistent Entities, Relations, and durable Operations using SQLite on one machine.

`@ontahi/sql` already provides mappings, parameterized read compilation, derived field
compilation, and a read runtime. Provider packages own mutations, returned values, physical
schemas, transaction lifecycles, and concurrency behavior. Use PostgreSQL and MySQL
conformance cases as references for each capability.

## Work

1. **Prove the Data Graph boundary.** Add the SQLite dialect and read executor. Exercise
   parameterized selections, projections, counts, ordering with nulls, nested Relations, and
   exact-one cardinality against a real file. Add CRUD for one Entity with exact mutation results.
   Prove that both writes in a two-command transaction roll back together.
2. **Complete the graph contract.** Cover composite identities, upsert, Relation mutations,
   many-to-many edges, and ordered Relations. Exercise two connections, including stale writes and
   competing updates. Establish the SQLite version and driver support, explicit type conversions,
   migration ownership, foreign keys, and diagnostics for unsupported mappings or physical types.
3. **Verify the local composition.** Exercise the packed `@ontahi/sqlite/data-graph` and `/tasks` exports together. Restart a
   representative app over the same database and recover its Entities, Relations, and a waiting
   Task. Describe the transaction guarantees of each adapter and the boundary between them.
4. **Assess durable Events separately.** Inventory the remaining capabilities for a full local
   stack. If a host needs retained delivery, prove occurrence retention, leases, retry, and
   Event-wait resumption in a separate slice. Document observation and worker capabilities
   according to the evidence.

## First slice

`@ontahi/sqlite/data-graph` composes a host-owned synchronous SQLite connection with the generic
SQL mappings, query compiler, and read runtime. SQLite owns parameter and row conversion, CRUD
`RETURNING`, and connection-scoped transactions. The initial conformance harness uses a real
file for reads, nested projections, exact-row CRUD, and rollback. Upsert, relationship commands,
and full local Data Graph and Task composition stay in the later slices above.

## Upsert and Relation mutation slice

SQLite now uses explicit conflict targets for merge and ignore, including batched upserts. The
shared SQL runtime conformance runs these cases on a real SQLite file. A separate integration case
verifies that a conflict on an unrelated unique key rolls back the whole batch, even when an outer
transaction catches the failure.

Direct Reference Fields support link and unlink with exact deltas, conditional assignment, and
participant and count constraints. Real-file tests exercise replacement, stale assignments,
idempotent clearing, and rollback inside a larger transaction.

Many-to-many commands validate explicit endpoints and participant constraints, apply link or
unlink to the selected pairs, and return exact edge deltas. Ordered moves preserve an
owner-plus-position unique constraint, report old and new neighbors, and fail or skip on
stale positions. The real-file tests exercise a stale move across two connections and verify
rollback of partial edge and position writes.

## Local composition proof

The package-consumer fixture installs `@ontahi/core`, `@ontahi/sql`, and `@ontahi/sqlite`
from locally packed artifacts. Four separate processes open the same SQLite file using
separate Data Graph and Task Storage connections. They seed a Conversation and out-of-order
Message inserts, recover the ordered history and waiting question, answer on the original run,
and verify that another response after completion is rejected. An append-only continuation
marker and the final Message establish that only one continuation ran in this rehearsal.

The proof covers a single active in-process executor and a restart while waiting. Data Graph
writes and Task Storage checkpoints have separate transaction boundaries.

## Node parity follow-up

1. **Filter by related tags.** Enable shared SQL relational Selections in the SQLite read
   runtime and advertise the capability on application storage. Run the same many-to-many
   tag Selection in memory and against a real SQLite file. Verify duplicates, nonmatches,
   pagination, count, and parameterized SQL at the connection boundary.
2. **Expand relational read conformance.** PostgreSQL and file-backed SQLite run a shared
   suite for nested paths, direct Relations, many-to-many deduplication, empty sets, complement,
   union, and exact-one before limiting. The suite checks statement counts at the SQL boundary
   for nested reads and exact-one. Both adapters also exercise Graph Read v2 source,
   intermediate, and target scopes, including complement and application capability negotiation
   without an extra SQL read. The file-backed tag test runs `EXPLAIN QUERY PLAN` on the emitted
   query and verifies indexed lookups by tag category and both join-table endpoints.
3. **Define remaining write and concurrency guarantees.** Relation-image Selections are
   read-only. Many-to-many edge joins require single-field endpoint identities. Document
   those boundaries in the compatibility matrix. File-backed round-trip tests cover text,
   numeric and Boolean values, enums, JSON, nulls, and References through `RETURNING` and
   a fresh connection. Unsupported parameters and stored representations surface conversion
   errors, and rejected writes leave no row behind.
   File-backed tests now verify that a competing writer receives `SQLITE_BUSY` at admission
   in DELETE and WAL modes, before its callback runs, and can retry after the first writer
   commits. In DELETE mode a read lock can block commit; the adapter rolls back both pending
   commands and the same connection can retry. The host owns the busy timeout, schema, indexes,
   and migrations.
4. **Record local runtime guarantees.** The packed restart proof establishes recovery of
   an explicitly checkpointed Interaction with a single active executor. The capability
   review below records graph observation, Task recovery, and retained Event delivery as
   separate capabilities.
   Data Graph transactions and Task Storage checkpoints are independent. Browser and WASM
   integration are deferred.

## Local runtime capability review

| Concern                       | Evidence today                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Remaining verification or implementation                                                                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data Graph observation        | The [SQLite runtime](../../packages/sqlite/src/data-graph/runtime.ts) polls through the existing connection lock. A [file-backed test](../../packages/sqlite/src/data-graph/runtime.integration.test.ts) verifies the initial snapshot, commits from both connections, suppression of rolled-back and unchanged results, and cancellation.                                                                                                                                                | Polling can coalesce intermediate results. Cross-process behavior has no separate process-level proof. Commit notifications and replay remain separate capabilities.                         |
| Task observation and recovery | [SQLite Task Storage](../../packages/sqlite/src/tasks/storage.ts) polls committed snapshots and fences conditional updates against the execution lease. The [LangGraph proof](../../packages/runtime-langgraph/src/sqlite-task-restart.integration.test.ts) kills a worker and resumes the same known run after expiry. The [packed restart proof](../../fixtures/package-consumer/src/sqlite-local-restart.mjs) independently covers a waiting Interaction with one in-process executor. | The LangGraph worker is given the run identity. Autonomous discovery and ordered snapshot replay are outside this proof. The native in-process executor keeps its single-executor guarantee. |
| Retained Event delivery       | The [SQLite Event Runtime](../../packages/sqlite/src/events/runtime.ts) passes the shared durable delivery proof, including late subscription, claim expiry, retry, and terminal failure. The [process test](../../packages/runtime-langgraph/src/sqlite-task-restart.integration.test.ts) publishes while the worker is down, then discovers the wait, acknowledges the matching Event, and completes the original Task.                                                                 | Live subscriptions, cursor replay, Event timeout continuations, and atomic graph publication are outside this slice.                                                                         |

## Packed composition with retained Events

The [package-consumer fixture](../../fixtures/package-consumer/src/sqlite-event-composition.mjs)
installs the packed Data Graph, Task Storage, and Event Runtime exports. On one file, the
first process commits an Entity and parks a Task on an Event wait. After that process is
killed, a publisher accepts the Event and exits. A replacement process resumes the run
with the in-process executor and writes a second Entity. A final fresh process verifies
both committed Entities, the same completed run, and the matching acknowledged Event.
The artifact verification script runs this fixture alongside the existing Interaction proof.

## Shared storage and transaction scope

Using one SQLite file gives these components a common persistence substrate. The current
composition still uses independent transaction boundaries. The broader
[shared Storage and UnitOfWork design](../backlog/177b-shared-storage-unit-of-work.md) is
deferred while the [browser SQLite Data Graph pilot](../current/177a-sqlite-browser-data-graph.md)
resumes.

## Acceptance

- [x] Read and command conformance passes using a real SQLite file.
- [x] Compositional rollback, Relation mutations, and supported physical value round trips are
      verified, with explicit diagnostics for unsupported cases.
- [x] A clean consumer installs the packed artifacts and restarts with both Data Graph and Task
      Storage enabled.
- [ ] The compatibility matrix, examples, and package README describe the verified guarantees.
- [x] Document the scope and remaining work for local observation and retained Event delivery.
- [x] Verify root Data Graph observation with two connections to a real SQLite file.
- [x] Verify Task snapshot observation across processes and checkpoint takeover after worker death.
- [x] Verify retained Event delivery to a parked Task after worker death.
- [x] A clean consumer verifies the packed Event Runtime alongside Data Graph and Task Storage.
- [ ] Changeset and release checks pass separately from the initial Task Storage release.
