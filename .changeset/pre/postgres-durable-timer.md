---
'@ontahi/core': minor
'@ontahi/postgres': minor
'@ontahi/runtime-langgraph': patch
'@ontahi/runtime-vercel-workflows': patch
---

Add a timer transition to explicit Tasks. PostgreSQL persists the deadline and resumes the same run from its saved checkpoint when due. PostgreSQL also supports continuing an Event wait on timeout, with one winner recorded under the worker lease. LangGraph and Vercel Workflow report these timer features as unsupported.

Compose durable timers with checkpointed retries for provider-idempotent Task effects. The retry preserves the provider key and attempt budget across worker restarts.
