---
id: ontahi.model
kind: model
title: Ontahi Model
parent: ontahi
status: active
horizon: now
supports:
  - ontahi
  - bookops.model
relatedPlans:
  - ontahi://plans/71-ontahi-bookops-semantic-model-convergence
  - ontahi://plans/77-domain-topology-and-graphos-layers
  - bookops://plans/78-first-class-authorization-and-relationship-policies
  - bookops://plans/79-graph-native-schema-dsl
  - ontahi://plans/116-ontahi-selection-model
  - ontahi://plans/122-ontahi-developer-book
  - ontahi://plans/128-ontahi-data-graph-execution-bridge
  - ontahi://plans/168-atlas-semantic-item-type-reconciliation
  - ontahi://plans/169-replicated-versioned-models-kernel-and-materializer-spi
migratedFrom: bookops://atlas/model
sourceCommit: 67713696
---

## Definition

Ontahi Model describes the framework vocabulary for expressing a system. The
Atlas Item groups concepts about identity, state, membership, behavior and
application composition. A concrete [[ontahi.model.application|Application]]
uses that vocabulary to assemble a domain graph and bind the capabilities that
execute it.

```mermaid
flowchart LR
  Model["Ontahi Model vocabulary"] -->|describes| Subjects["Entities, Relations and Operations"]
  Subjects -->|compose into| Application["Application graph"]
  Module["Semantic Module · shaping"] -->|would contribute to| Application
  Concern["Runtime concern · shaping"] -->|can apply across| Subjects
```

## Collections, Modules and concerns

This Item acts as a collection for navigating related concepts. Its child links
organize the reading path. Cross-links express relationships that can span
several branches of the collection.

A [[ontahi.model.semantic-module|Semantic Module]] is a proposed named contribution
to a concrete Application graph. It can own declarations, depend on contributions
from other Modules and expose named extensions. A
[[ontahi.model.semantic-subjects-and-runtime-concerns|runtime concern]] such as
auditability can apply to Entities and Operations across multiple Modules.
A future Atlas view could make those relationships visible from either the
Module or the concern. Plan 160 leaves the composition contract open.

## Item typing

Atlas Item metadata keeps three concerns distinct:

1. `kind` describes the durable document shape, such as `concept`, rather than the runtime thing it
   explains.
2. `typeOf` names the most specific semantic Item type or specialization established by the
   concept.
3. broader membership follows that type chain. For example, Durable Operation is directly a Domain
   Operation, while Domain Operation is directly an Atlas Operation; Durable Operation therefore
   inherits Atlas Operation meaning without repeating it.

Placement under another Item expresses navigation and ownership, not semantic typing. A concept
living below Domain Operation is not automatically an executable Operation: invocation, binding,
resilience, and interaction concepts keep their own meaning until evidence supports a narrower
type.

The first developer book and executable Todo application are now the canonical narrative and
pressure test for this model. Atlas preserves the durable distinctions as APIs continue to evolve.

## Child Items

1. [`Application`](./model/application.md)
2. [`Entity`](./model/entity.md)
3. [`Field`](./model/field.md)
4. [`Model Expression`](./model/model-expression.md)
5. [`Identity And Locator`](./model/identity-and-locator.md)
6. [`Ref`](./model/ref.md)
7. [`Relation`](./model/relation.md)
8. [`View`](./model/view.md)
9. [`Value`](./model/value.md)
10. [`Selection`](./model/selection.md)
11. [`Query`](./model/query.md)
12. [`Command`](./model/command.md)
13. [`Domain Operation`](./model/domain-operation.md)
14. [`Operation Invocation`](./model/operation-invocation.md)
15. [`Durable Operation`](./model/durable-operation.md)
16. [`Authority`](./model/authority.md)
17. [`Model-Backed Operation Execution`](./model/model-backed-operation-execution.md) (shaping)
18. [`Intent Resolution`](./model/intent-resolution.md) (shaping)
19. [`Operation Interaction`](./model/operation-interaction.md) (shaping)
20. [`Semantic Program Kernel`](./model/semantic-program-kernel.md) (shaping)
21. [`Semantic Subjects And Runtime Concerns`](./model/semantic-subjects-and-runtime-concerns.md)
    (shaping)
22. [`Semantic Module`](./model/semantic-module.md) (shaping)
23. [`Operation Execution Resilience`](./model/operation-execution-resilience.md) (shaping)
24. [`Operation Implementation Binding`](./model/operation-implementation-binding.md) (shaping)
25. [`Replicated Versioned Model`](./model/replicated-versioned-model.md) (shaping)
26. [`System Model Lenses`](./model/system-model-lenses.md) (shaping)

## Adjacent Runtime Shapes

1. [`Operation Contracts`](./operation-contracts.md) declare admissible input, output, failure, and
   lifecycle meaning.
2. [`Runtime Capability Model`](./application-architecture-surface/runtime-capabilities.md)
   interprets the Application in a concrete environment.
3. [`Data Graph Execution Routing`](./application-architecture-surface/data-graph-execution-routing.md)
   chooses direct or remote execution without changing Query and Command vocabulary.
4. [`Ontahi Source Code Organization`](./source-code-organization.md) owns packages, adapters,
   projections, and independent distribution.
