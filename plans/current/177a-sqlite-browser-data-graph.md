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
migration of existing browser data remain separate work. Shared storage and cross-concern
transactions are deferred to [plan 177b](../backlog/177b-shared-storage-unit-of-work.md).

## Evidence and remaining work

The journal can opt into sql.js with `?storage=sqlite`. The Browser Application accepts
a transactional Data Graph runtime. Domain Operations and their existingRef lookups
use the scoped SQLite transaction. The example only configures the engine and the schema.
The production build was exercised in Chromium using static files, including WASM loading,
creation of a day entry, and appending a second gratitude. The parity test also runs the
Browser Application against both memory and SQLite WASM.

The pilot currently opens SQLite in memory. Verify persistence after reload and the
many-to-many tag filter in a follow-up. The tags work from the earlier browser experiment
has yet to land in main.

Consider consolidating the journal into TodoList once its model-backed behavior has a viable
client-side story. Keep the journal while it offers a smaller test for local Data Graph
behavior.
