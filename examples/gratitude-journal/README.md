# Gratitude Journal

This example runs Domain Operations entirely inside the browser, using the browser runtime
package and IndexedDB. Its model and UI are defined here. Devtools Activity records
each invocation and the console can query `JournalEntry.many()`.

```sh
pnpm build:packages
pnpm --filter @ontahi/example-gratitude-journal dev
```

Open the URL printed by Vite. The example also works at `/examples/gratitude-journal/` when Vite
serves the repository root. Runtime configuration lives in `src/runtime/`, SQLite setup in `src/storage/`, and the
screen and Devtools in `src/ui/`. Each adapter opens its own storage.

## SharedWorker demo

Open `/?transport=shared-worker&delay=6000` in one tab and
`/?transport=shared-worker` in another tab on the same origin. Both tabs show the same shortened
runtime ID. Save from the first tab and wait until the second shows one Operation in progress.
Close the first tab. The second tab should show the saved gratitude when the Operation finishes,
and you can continue writing from there.

`delay` is a per-tab demo delay in milliseconds, capped at 15 seconds. The worker delays dispatch
without blocking reads or modifying the domain Operation. The example broadcasts only the runtime
ID, active-operation count, and refresh revision. Journal data is read through Runtime Protocol.
Devtools Activity records each tab's own exchanges.

Use only one deployment mode at a time per origin. In-process and SharedWorker mounts share the
same IndexedDB namespace and hold separate in-memory snapshots if opened together.

## SQLite in OPFS

Open `/?storage=sqlite` to run the journal using the official SQLite WASM engine in a
dedicated Worker. The Worker serves the same Domain Operations over MessagePort and
stores their committed SQLite data in the origin's private file system. It uses a separate
database from the default IndexedDB mode. The OPFS access handle pool opens one SQLite
journal per origin at a time. To share that connection across tabs, open
`/?storage=sqlite&transport=shared-worker` in both. A Web Lock elects one tab to
start the DedicatedWorker and relay requests from the SharedWorker. When that tab closes, the
remaining tab reopens the same SQLite database in a new DedicatedWorker. Use one SQLite deployment
mode at a time on the same origin. The in-memory SQLite mode is available at
`/?storage=sqlite-memory`.

Build the example and run `node examples/gratitude-journal/test/sqlite-opfs.mjs` from the
repository root with Playwright Chromium installed. The check saves an entry, closes
Chromium, reopens the same profile, reads the original entry, and appends to it.

Tags belong to individual gratitudes. The same tag can be linked to multiple items, and
unlinking one item leaves the other links intact. The tag filter uses a relational Selection
over the join table in SQLite mode. Prior journal entries are imported into the individual
gratitude model within their existing storage mode. The browser proof exercises tag reuse,
unlinking, and filtering across browser restarts. Pass `--indexed-db` to run it with the default
snapshot storage.

Pass `--shared-worker` to the same proof to write from two tabs, observe both writes,
close the first tab, and continue writing before restarting the browser. The flag can
also be combined with `--indexed-db`.

### Durable Operations on SQLite WASM

Open `/?storage=sqlite-entities` to try `JournalSummary.generate` on SQLite WASM and OPFS.
This opt-in mode uses a fresh demo database for both journal data and execution Entities.
After you click **Generar resumen**, open **Activity → Shared** to see the execution waiting
on its eight-second Timer. Close all Journal tabs and reopen the same URL. The new worker
resumes from the saved count and publishes one summary under the original execution ID.

To exercise a full browser restart, build the example and run
`node --test examples/gratitude-journal/test/entity-durable-opfs.mjs` from the repository root.

## Durable summary in the SharedWorker

Add an entry in `/?transport=shared-worker`. Open
`/?transport=shared-worker&delay=15000` and choose **Generar resumen**. Devtools shows `JournalSummary.generate` under
**Activity → Shared**. Close the browser while the run is active and reopen the Journal at
the same origin and profile. The SharedWorker resumes the persisted run and publishes its
summary to the graph.

The pilot uses IndexedDB for both the run checkpoint and the Journal, with separate commits.
The summary Entity uses the run ID as its identity. Replaying an unfinished run after its
summary committed leaves that Entity in place.

The Journal binds the reusable IndexedDB Task Storage through a dedicated database. The
SharedWorker imports existing pilot runs using their original IDs. Graph summaries
already published by the pilot keep their identities during recovery.

## Entity-backed Durable Operation in two tabs

Open `/?storage=indexeddb-entities&delay=10000` in one tab and
`/?storage=indexeddb-entities` in another. Save a gratitude, choose **Generar resumen**,
and close the initiating tab after the button re-enables and before the demo Timer expires. The other tab completes
`JournalSummary.generate` and shows the result. The Operation counts entries once,
saves that count in its checkpoint, and publishes the summary using the original run ID.
`delay` is capped at 15 seconds. With no delay, the worker continues immediately.

This opt-in mode uses one IndexedDB Entity graph for the Journal and its executions.
It opens a fresh demo database. The SharedWorker and snapshot modes retain access to
their existing demo data in their original databases.

The Chromium test runs against the built example:

```sh
pnpm --filter @ontahi/example-gratitude-journal build
node --test examples/gratitude-journal/test/entity-durable-indexed-db.mjs
```

## Inspect execution placement

Open `/?transport=shared-worker&placement=1` on the local IndexedDB Journal. Save an
entry, open Devtools and select its `Gratitude.write` exchange in **Activity → Local**.
**Execution placement** shows the configured target, selected transport, worker identity and
outcome when they are available. The demo opts into placement per connection. Hosted
applications still need to authorize disclosure in their Runtime Protocol host.

The same URL enables the **Topology** view in Devtools. Select `journal-worker`
under **Targets** to see its current **Instances** and Operation **Placements**.
**Refresh** requests a fresh snapshot from the worker.

With `/?placement=1`, **Topology → Diagram** shows the local tab connected to its
in-process runtime. With `/?transport=shared-worker&placement=1` open in two tabs,
the diagram shows two MessagePort connections to the same runtime. Close one tab
and select **Refresh** in the other to see the remaining connection. Where Web Locks are
available, the browser releases a tab’s presence lock when its document closes, so the
worker can prune it even when the disconnect message is lost. Select the
runtime to inspect its destination in **Instances** and **Placements**.

The local and SharedWorker hosts use the two declarations in `src/runtime/topology.ts`.
Each declares one execution target and the Journal graph storage. The topology infers the
default target and binds the only storage to it. The browser connects to the SharedWorker
through MessagePort, and the worker reports the live client connections in its snapshot.
