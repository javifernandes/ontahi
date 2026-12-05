# Managed Workflow lost queue acknowledgment probe

Deploy only to an isolated preview. The function requires `QUEUE_PROOF_KEY`. Use a fresh
temporary directory per run to keep the Task and submission journal separate. Build
`workflows/probe.ts` with Workflow CLI target `vercel-build-output-api` and
`--workflow-manifest manifest.json`. Bundle `queue-proof.ts` for Node into
`.vercel/output/functions/api/queue-proof.func/index.js` with the generated manifest.
Configure it as a Node function with `shouldAddHelpers: true` and CommonJS exports.

Keep the generated Workflow flow and step queue triggers. For delivery timing evidence,
log a marker at the start of the generated flow handler before delegating to
`workflowEntrypoint`. Deploy the build output as a preview with a random `QUEUE_PROOF_KEY`
and keep the key in a mode-0600 `.probe-key` file in the temporary directory. The driver
uses the authenticated Vercel CLI to reach a preview protected by Deployment Protection.

From the temporary directory, set `ONTAHI_MANAGED_QUEUE_PREVIEW` and invoke the repository's
`drive.mjs` with Node's `--conditions=react-server`, first with `first` and then with
`second`. Use `VERCEL_CLI` to select a CLI binary if needed. The first dispatcher saves the
same encoded Workflow submission before it mutates the managed backend. The second
reuses the original Task admission, attaches that Workflow ID, and checks the managed
step history again after the delayed-delivery window.

Run the two commands back to back while the Workflow is still pending. The replacement
must finish before the original 70-second delay expires. If the original delivery already
started, use a fresh attempt. The driver checks the journal again after the delay window.
