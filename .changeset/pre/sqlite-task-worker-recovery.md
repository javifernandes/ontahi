---
'@ontahi/sqlite': minor
'@ontahi/runtime-langgraph': patch
---

Support cross-process SQLite Task snapshot polling and lease-guarded updates. LangGraph observes
persisted snapshots when Task Storage supplies them. A replacement executor can recover a known
SQLite Task run after the previous worker's lease expires.
