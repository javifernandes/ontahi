---
'@ontahi/core': patch
---

Add `assistant.nativeInput()` for Assistant engines with a built-in question capability. Bind the engine's open-text prompt to a durable Interaction without defining a model-facing tool.

Supply a default open-question tool to Assistant start/resume bindings, with an explicit opt-out. Allow a native conversation service to bind directly to a durable turn with shared message progress and resource-evidence reporting.
