# 177. SQLite Data Graph and Local Runtime

Status: next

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
3. **Verify the local composition.** Expose `@ontahi/sqlite/data-graph` alongside `/tasks`. Restart a
   representative app over the same database and recover its Entities, Relations, and a waiting
   Task. Describe the transaction guarantees of each adapter and the boundary between them.
4. **Assess durable Events separately.** Inventory the remaining capabilities for a full local
   stack. If a host needs retained delivery, prove occurrence retention, leases, retry, and
   Event-wait resumption in a separate slice. Document observation and worker capabilities
   according to the evidence.

## Acceptance

- [ ] Read and command conformance passes using a real SQLite file.
- [ ] Compositional rollback, Relation mutations, and supported physical value round trips are
      verified, with explicit diagnostics for unsupported cases.
- [ ] A clean consumer installs the packed artifacts and restarts with both Data Graph and Task
      Storage enabled.
- [ ] The compatibility matrix, examples, and package README describe the verified guarantees.
- [ ] Changeset and release checks pass separately from the initial Task Storage release.
