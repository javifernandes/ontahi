---
id: ontahi.runtime-resource-binding
kind: concept
title: Runtime Resource Binding
parent: ontahi.application-architecture-surface
status: active
horizon: now
supports:
  - ontahi.model.resource
  - ontahi.model.model-backed-operation-execution
  - ontahi.runtime-capability-model
relatedPlans:
  - ontahi://plans/125a-model-execution-resource-governance
  - ontahi://plans/165-contextual-resource-bindings-and-reusable-configuration-modules
---

A Runtime Resource Binding connects a resource identity to a concrete capability such as a
model provider or a service client. Binding resolution can use trusted invocation context. The
operation can name the resource while the host chooses how to supply it.
