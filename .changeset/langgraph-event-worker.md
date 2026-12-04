---
'@ontahi/core': minor
'@ontahi/postgres': minor
'@ontahi/runtime-langgraph': minor
---

Expose LangGraph's `runEventsOnce()` for workers to discover retained Event waits and recover claimed Event continuations through PostgreSQL without client observation. Apply the updated Task schema for the Event discovery index.
