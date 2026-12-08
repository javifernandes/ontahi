---
'@ontahi/core': patch
'@ontahi/postgres': patch
---

Keep the accepted storage revision when a replicated collection observation changes neither records
nor frontier. PostgreSQL checks that revision without reloading the snapshot. Frontier-only
advances still persist, and an observation based on a superseded revision is rejected.
