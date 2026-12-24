---
'@ontahi/core': patch
'@ontahi/postgres': patch
'@ontahi/sql': patch
---

Allow receiver-owned relational Selections to scope Graph Read. Reuse a bounded membership
Selection as a guard for an exact-target update in an atomic Operation, with native in-memory
and PostgreSQL execution and fail-closed provider capability checks.

Successful guarded updates notify transaction-local observers and record only the changed
target for committed observers. SQL membership guards preserve equality against null.
