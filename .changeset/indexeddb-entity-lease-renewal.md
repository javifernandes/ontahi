---
'@ontahi/sql': patch
---

Share the Entity checkpoint polling loop with browser workers so IndexedDB executions renew their leases and can recover after the owning tab closes.
