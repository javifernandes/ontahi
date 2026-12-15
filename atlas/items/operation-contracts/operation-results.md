---
id: ontahi.operation-contracts.operation-results
kind: capability
title: Operation Results
parent: ontahi.operation-contracts
status: active
horizon: now
supports:
  - ontahi.operation-contracts
relatedPlans:
  - bookops://plans/75-operation-result-contracts
  - bookops://plans/75b-canonical-operation-invocation-results
  - ontahi://plans/100f-operation-invocation-capability
  - bookops://plans/75c-durable-operation-result-contracts
  - bookops://plans/75d-graph-native-durable-operation-lifecycle-contracts
  - ontahi://plans/128a-ontahi-recursive-views-and-projectable-operation-results
  - ontahi://plans/128b-ontahi-projectable-operation-client-bridge
migratedFrom: bookops://atlas/operation-contracts/operation-results
sourceCommit: 67713696
---

## Definition

Operation Results describe what callers can observe from an
[[ontahi.model.operation-invocation|Operation Invocation]]. The Operation declares
its output. The invocation result reports how the request concluded. A durable
invocation can first return a run reference, through which callers observe
progress and final output.

```mermaid
flowchart LR
  Operation["Domain Operation"] -->|declares| Output["Output contract"]
  Invocation["Operation Invocation"] -->|returns| Result["Invocation Result"]
  Output -->|shapes successful value| Result
  Result -->|durable success can carry| Run["Task run reference"]
  Run -->|provides| Progress["Progress and final output"]
```

## Immediate invocation results

The `kind` discriminator lets a caller distinguish the success value, invalid
input, rejection before execution, an executed failure, and an error with an
unknown execution state. For example:

```json
{
  "ok": false,
  "kind": "input_invalid",
  "executed": false,
  "message": "Invalid input",
  "issues": [{ "path": "title", "message": "Title is required" }]
}
```

The server application facade returns the discriminated `OperationInvocationResult`.
Explicitly raw execution APIs expose their lower-level runtime envelopes. The
browser-local Gratitude Journal client currently exposes a smaller surface: it
resolves with the success value or throws a message on failure.

## Projectable results

An Operation whose output is explicitly `self.one()` or `self.many()` returns a projectable
Selection result. A local or generated React caller may apply `.as(view)` before execution; the
runtime combines the Operation's semantic population with the caller's recursive View into one
storage Query. Fixed and durable outputs remain non-projectable.

## Durable results

Durable semantic invocation returns a task-run reference immediately. Progress and final output remain distinct reflected contracts observed through that run.

Progress, step outputs, and final output are graph-native result contracts preserved through task projection, code generation, runtime validation, and Explorer reflection. A reflected durable contract is incomplete when any generated registry or runtime can see only its TypeScript return types.
