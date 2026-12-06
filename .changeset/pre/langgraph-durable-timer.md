---
'@ontahi/core': minor
'@ontahi/postgres': minor
'@ontahi/runtime-langgraph': minor
---

Support one-shot durable Task timers in LangGraph. A worker can discover and resume due PostgreSQL Task checkpoints independently of snapshot reads and observation. An Event wait can opt into continuing on timeout using the same polling entry point. Provider-idempotent retries compose with that timer to preserve the provider key and attempt budget across restart.
