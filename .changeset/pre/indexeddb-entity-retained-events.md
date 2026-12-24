---
'@ontahi/core': patch
'@ontahi/sql': patch
---

Expose transaction-scoped retained Event delivery for Entity checkpoint hosts. The IndexedDB worker can persist the Event consumption and resume checkpoint in one commit and recover either cleanly after a rollback.
