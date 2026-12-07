---
'@ontahi/runtime-vercel-workflows': patch
---

Generate a sandbox-safe Vercel Workflow for hosts that run a complete task inside one Node step. The generated workflow imports the server runner only inside the step and disables automatic retries of the whole task.
