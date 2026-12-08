---
'@ontahi/core': patch
---

Expose `assistant.input` and `assistant.turn` from the server runtime. Applications can project an open question to an engine tool or bind a native question to a durable input Interaction, then resume the original turn with the claimed text reply and its persisted engine correlation.
