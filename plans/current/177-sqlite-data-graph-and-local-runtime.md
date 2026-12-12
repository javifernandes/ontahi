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
   review below scopes live graph observation and retained Event delivery as separate work.
   Data Graph transactions and Task Storage checkpoints are independent. Browser and WASM
   integration are deferred.

## Local runtime capability review

| Concern                       | Evidence today                                                                                                                                                                                                                                                                                                                                                                      | Remaining verification or implementation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data Graph observation        | [SQLite runtime](../../packages/sqlite/src/data-graph/runtime.ts) streams one read and has no `observe()` implementation. The [application observer](../../packages/core/src/runtime/server/ontahi.ts) requires that capability.                                                                                                                                                    | Define the observation contract before adding the capability. Prove initial snapshot, updates after commit, no notification for rolled-back writes, cancellation, and behavior for writes from another connection or process. Decide whether a later implementation offers invalidation only or also supports replay.                                                                                                                                                                                                                  |
| Task observation and recovery | [Task Storage](../../packages/sqlite/src/tasks/storage.ts) persists snapshots, explicit checkpoints and exclusive claims. The [in-process projection](../../packages/core/src/runtime/server/tasks/task-run-observation.ts) provides local live snapshots. The [packed restart proof](../../fixtures/package-consumer/src/sqlite-local-restart.mjs) recovers a waiting Interaction. | Cross-process Task snapshot streaming and worker lease or takeover are separate requirements, outside the current restart proof.                                                                                                                                                                                                                                                                                                                                                                                                       |
| Retained Event delivery       | SQLite exposes Data Graph and Task Storage. An Event-wait claim coordinates a waiting Task; occurrence retention, delivery and settlement belong to the Event Runtime. Core defaults to process-local live events.                                                                                                                                                                  | A future SQLite Event Runtime should pass the [shared durable Event conformance proof](../../packages/postgres/src/events/postgres-event-runtime.integration.test.ts) against a real file. Cover stable subscriptions and correlation, restart with pending occurrences, competing consumers, lease expiry and stale-claim fencing, acknowledgement, release, retry and terminal failure. Prove a parked Task resumes after an Event is accepted while the executor is offline. Treat atomic graph publication as a separate contract. |

## Acceptance

- [ ] Read and command conformance passes using a real SQLite file.
- [x] Compositional rollback, Relation mutations, and supported physical value round trips are
      verified, with explicit diagnostics for unsupported cases.
- [x] A clean consumer installs the packed artifacts and restarts with both Data Graph and Task
      Storage enabled.
- [ ] The compatibility matrix, examples, and package README describe the verified guarantees.
- [x] Document the scope and remaining work for local observation and retained Event delivery.
- [ ] Changeset and release checks pass separately from the initial Task Storage release.
