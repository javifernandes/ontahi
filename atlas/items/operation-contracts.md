---
id: ontahi.operation-contracts
kind: system-primitive
title: Operation Contracts
parent: ontahi
status: active
horizon: now
supports:
  - ontahi
  - bookops
  - bookops.semantic-editorial-experience
relatedPlans:
  - ontahi://plans/142-declarative-model-semantics-and-execution-planning
  - ontahi://plans/142a-existing-operation-contract-compatibility-baseline
  - ontahi://plans/142e-portable-operation-condition-bridge
migratedFrom: bookops://atlas/operation-contracts
sourceCommit: 67713696
---

## Definition

An Operation Contract describes how a caller can invoke a
[[ontahi.model.domain-operation|Domain Operation]], what the runtime checks and
what the caller can observe. The
[[ontahi.graph-native-schema-dsl|Graph-Native Schema DSL]] supplies the schema
vocabulary for [[ontahi.operation-contracts.operation-inputs|inputs]] and
[[ontahi.operation-contracts.operation-results|results]].

```mermaid
flowchart LR
  Operation["Domain Operation"] -->|declares| Contract["Operation Contract"]
  Contract -->|describes accepted| Input["Operation Inputs"]
  Contract -->|defines checks| Conditions["Conditions"]
  Contract -->|describes observable| Results["Operation Results"]
  Conditions -->|portable conditions use| Expression["Model Expression"]
```

## Portable input conditions

Plan 142e replaced callback-valued top-level contracts during the alpha. `contracts.pre` now owns
an object of named portable input conditions. Codegen analyzes their natural TypeScript expressions
without executing them and emits versioned Model Expression IR. The canonical runtime metadata
contains a stable id, dependencies, and conventional rejection; it is reflected and shared with
generated clients. Advisory evaluation may be satisfied, rejected, or unknown, and never removes
authoritative evaluation before the body.

The portable Operation-condition bridge covers pure checks on input, such as comparing
Ref identities. Derived Fields also use [[ontahi.model.model-expression|Model Expression]]
through their own graph-read lifecycle. Stateful checks and invariants need explicit rules
for when they read and how they participate in a transaction.

## Opaque checks and transactions

Arbitrary server-only checks remain available through the explicit `contract(...)` Layer Concern.
Its pre/post callbacks may be synchronous, Promise-valued, or Effect-valued and may produce
`OperationFailure` values. They remain intentionally opaque to reflection and clients. In an
ordinary Operation an opaque post failure does not undo body effects; in `operation.atomic(...)`,
requirements, portable preconditions, and opaque pre/body/post checks execute inside the same Data
Graph transaction and can roll it back.

## Child Items

1. [`Operation Inputs`](./operation-contracts/operation-inputs.md)
2. [`Operation Results`](./operation-contracts/operation-results.md)
