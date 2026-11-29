---
'@ontahi/runtime-vercel-workflows': minor
'@ontahi/core': minor
'@ontahi/postgres': minor
---

Support explicit Task timer transitions and opt-in Event timeout continuation with Workflow sleeps and persisted Task checkpoints. Timer waits require Task Storage with conditional updates and atomic timer claims by identity. Verify that provider-idempotent retry backoff preserves the run, provider key, and attempt budget after a Local World worker restart.
