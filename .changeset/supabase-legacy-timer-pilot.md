---
'@ontahi/supabase': patch
---

Extend the PostgREST migration pilot to legacy TaskStorage runs parked on a Timer. Preserve the checkpoint and its original deadline so the target worker resumes it when due.
