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

## Acceptance

- [ ] Read and command conformance passes using a real SQLite file.
- [ ] Compositional rollback, Relation mutations, and supported physical value round trips are
      verified, with explicit diagnostics for unsupported cases.
- [ ] A clean consumer installs the packed artifacts and restarts with both Data Graph and Task
      Storage enabled.
- [ ] The compatibility matrix, examples, and package README describe the verified guarantees.
- [ ] Changeset and release checks pass separately from the initial Task Storage release.
