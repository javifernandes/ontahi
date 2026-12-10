---
id: ontahi.resource-quota
kind: concept
title: Resource Quota
parent: ontahi.application-architecture-surface
status: active
horizon: now
supports:
  - ontahi.model.resource
  - ontahi.authority-policies
relatedPlans:
  - ontahi://plans/125a-model-execution-resource-governance
---

A Resource Quota bounds consumption for a subject and resource. An execution can ask for
admission before calling a provider and record usage afterward. The unit depends on the
resource, such as tokens or calls. A quota is a consumption policy, independent of
authorization to invoke the operation.
