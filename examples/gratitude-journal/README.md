# Gratitude Journal

This example runs Domain Operations entirely inside the browser, using the browser runtime
package and IndexedDB. Its model and UI are defined here. Devtools Activity records
each invocation and the console can query `JournalEntry.many()`.

```sh
pnpm build:packages
pnpm --filter @ontahi/example-gratitude-journal dev
```

Open the URL printed by Vite. The example also works at `/examples/gratitude-journal/` when Vite
serves the repository root, on the original fixture's origin. On that origin the example seeds
its first IndexedDB save from the previous localStorage adapter when present. The old keys are
available as a fallback until the first successful IndexedDB save.
