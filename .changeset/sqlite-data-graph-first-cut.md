---
'@ontahi/sqlite': patch
'@ontahi/sql': patch
---

Add an initial SQLite Data Graph adapter with parameterized graph reads, Entity CRUD and compositional transactions over a host-owned SQLite connection.

Allow SQL dialects to encode selection parameters using the field definition, so SQLite can match JSON values using their stored representation.
