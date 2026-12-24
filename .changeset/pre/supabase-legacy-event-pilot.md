---
'@ontahi/supabase': patch
---

Extend the PostgREST migration pilot to a legacy TaskStorage run waiting on one retained Event. Preserve the run and delivery identities and retire the legacy delivery in the same transaction.
