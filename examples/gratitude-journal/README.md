# Gratitude Journal

This example runs Domain Operations entirely inside the browser, using the browser runtime
package and IndexedDB. Its model and UI are defined here. Devtools Activity records
each invocation and the console can query `JournalEntry.many()`.

```sh
pnpm build:packages
pnpm --filter @ontahi/example-gratitude-journal dev
```

Open the URL printed by Vite. The example also works at `/examples/gratitude-journal/` when Vite
serves the repository root. Select the storage adapter in `src/local-runtime.ts`. Each adapter
opens its own storage and starts empty if it has no saved entries.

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

Append `?storage=sqlite` to try the SQLite WASM pilot. It runs the same operations and graph
reads through the shared SQLite Data Graph adapter. This mode opens an in-memory database
and starts fresh on reload. The default IndexedDB mode still persists journal entries.
