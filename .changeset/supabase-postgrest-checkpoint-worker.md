---
'@ontahi/supabase': patch
'@ontahi/sql': patch
'@ontahi/postgres': patch
'@ontahi/mysql': patch
'@ontahi/sqlite': patch
---

Add a PostgREST checkpoint worker for host-owned RPCs. Share fenced execution and lease renewal with direct SQL, including an ownership-checked load before dispatching a checkpoint step.
