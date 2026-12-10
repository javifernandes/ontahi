---
id: ontahi.runtime-persistence
kind: concept
title: Runtime Persistence
parent: ontahi.application-architecture-surface
status: active
horizon: now
supports:
  - ontahi.model.entity
  - ontahi.model.durable-operation
  - ontahi.storage-schema-contract-validation
---

Persistence supplies storage for application state. Data Graph storage persists entities and
relations. Durable execution snapshots and retained events have their own storage contracts
and can be configured independently. Retention and expiry belong to the policy for each kind
of state.
