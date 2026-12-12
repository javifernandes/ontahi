# 177a. SQLite Data Graph in the Browser

Status: current

Canonical ID: `ontahi://plans/177a-sqlite-browser-data-graph`

## Goal

Resume the browser-only gratitude journal and determine how much of the Node SQLite Data
Graph adapter can run in the browser. Keep the journal's Entities, Relations, Domain
Operations, and UI as the reference workload. [Plan 177](177-sqlite-data-graph-and-local-runtime.md)
provides the Node baseline.

## First proof

1. Inventory the reusable SQL mappings, query compilation, value conversion, and transaction
   behavior. Identify the browser connection boundary and any changes needed for async calls.
2. Run the journal's existing operations against SQLite WASM through the browser runtime.
   Verify a many-to-many filter by tags in SQL and a committed write that survives reloading.
3. Record which guarantees were verified in the adapter capability matrix. Keep the existing
   IndexedDB configuration available during the comparison.

The initial proof covers the Data Graph. Task execution, Event delivery, server sync, and
migration between browser storage adapters remain separate work. Shared storage and cross-concern
transactions are deferred to [plan 177b](../backlog/177b-shared-storage-unit-of-work.md).

## Evidence and remaining work

The journal opens the official SQLite WASM engine in a dedicated Worker with
`?storage=sqlite`. The Browser Application accepts a transactional Data Graph runtime.
Domain Operations and their existingRef lookups use the scoped SQLite transaction.
MessagePort returns the result after SQLite commits to its OPFS database. The example
configures the engine, schema, and worker host.

The [Chromium proof](../../examples/gratitude-journal/test/sqlite-opfs.mjs) links one tag to
two individual Gratitudes, closes and reopens the same browser profile, unlinks one
Gratitude, and verifies the filter after another restart. It runs with either OPFS or
IndexedDB. The parity test verifies that SQLite executes the many-to-many Selection as one
SQL statement with a membership predicate over the join table. The OPFS pool allows one
open journal per origin. With `?storage=sqlite&transport=shared-worker`, both tabs route
to one SQLite connection. A Web Lock elects the tab that hosts its DedicatedWorker. The
Chromium proof verifies that writes are visible in both tabs and that the surviving tab
can reopen the database and continue writing after the elected tab closes. The
[capability matrix](../../docs/developers/03-runtimes/05-adapter-capability-matrix.md#browser-data-graph)
records those guarantees.

Consider consolidating the journal into TodoList once its model-backed behavior has a viable
client-side story. Keep the journal while it offers a smaller test for local Data Graph
behavior.
