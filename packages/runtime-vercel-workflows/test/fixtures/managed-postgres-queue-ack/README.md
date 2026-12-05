# Managed Vercel submission recovery with PostgreSQL

Use an isolated preview and an empty disposable PostgreSQL database. The probe exercises the
adapter runtime, its submission worker, the Workflow executor, and PostgreSQL Task Storage.

Copy these sources to a fresh directory with access to `workflow`, `effect`, `pg`, and the
built Ontahí workspace packages. Bundle `host.ts` into `host.cjs` for Node with the
`react-server` condition before building the Workflow with
`workflow build --target vercel-build-output-api --workflow-manifest manifest.json`.
Bundle `proof.ts` with the same condition as a CommonJS Node function into
`.vercel/output/functions/api/queue-proof.func/index.js` and enable `shouldAddHelpers`.
Keep the generated Workflow queue triggers. A flow-handler log marker ahead of the original
handler is useful for correlating the delayed delivery.

Deploy the build output as a Vercel preview with `PROBE_DATABASE_URL` and a random
`QUEUE_PROOF_KEY`. Keep the key in a private `.probe-key` file alongside the local deployment
JSON and run `node drive.mjs first && node drive.mjs second` from that directory. The driver
uses the authenticated Vercel CLI and accepts `VERCEL_CLI` as a binary override.

The first request terminates the process after the managed queue returns a receipt. The
second process polls the adapter's submission worker and checks the same IDs and one
PostgreSQL continuation audit row before and after the delayed delivery.
