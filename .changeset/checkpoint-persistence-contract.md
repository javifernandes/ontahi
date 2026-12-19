---
'@ontahi/sql': patch
'@ontahi/mysql': patch
'@ontahi/postgres': patch
'@ontahi/sqlite': patch
---

Expose the experimental checkpoint persistence contract used by the Entity-backed Task worker for fenced claims, renewal, and writes. Verify the same lease and retained Event settlement behavior over direct PostgreSQL and a PostgREST RPC prototype.
