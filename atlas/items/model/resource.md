---
id: ontahi.model.resource
kind: concept
title: Resource
parent: ontahi.model
status: active
horizon: now
supports:
  - ontahi.model.semantic-subjects-and-runtime-concerns
  - ontahi.runtime-resource-binding
  - ontahi.resource-quota
relatedPlans:
  - ontahi://plans/125a-model-execution-resource-governance
---

A Resource is a named capability or consumable an execution uses, such as a model, an external
service, or a metered budget. A stable resource identity lets the runtime resolve a binding
and attribute usage to the same capability across invocations.
