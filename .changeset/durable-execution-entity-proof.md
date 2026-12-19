---
'@ontahi/core': patch
'@ontahi/sql': patch
'@ontahi/sqlite': patch
'@ontahi/postgres': patch
'@ontahi/mysql': patch
---

Add opt-in Entity-backed TaskStorage for explicit Durable Operation checkpoints in SQLite, PostgreSQL, and MySQL, with recoverable worker leases and support for durable Interaction and timer waits. The same-store retained Event profile commits delivery acknowledgement together with the execution checkpoint.

Add explicit atomic Event publication for business Operations when the Graph and retained Event runtime share a SQLite, PostgreSQL, or MySQL transaction.

The Entity-backed task binding supports idempotent admission and retains ordered snapshots across hosts.
