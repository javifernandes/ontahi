---
id: ontahi.model.derived-field
kind: concept
title: Derived Field
parent: ontahi.model.field
typeOf: ontahi.model.field
status: active
horizon: now
supports:
  - ontahi.model.model-expression
  - ontahi.model.query
  - ontahi.model.view
relatedPlans:
  - ontahi://plans/142f-virtual-derived-fields-and-classroom-capacity
---

## Definition

A Derived Field is a read-only [[ontahi.model.field|Field]] whose value the
runtime computes from model data when it reads the Entity. Its schema describes
the result. Its [[ontahi.model.model-expression|Model Expression]] describes the
calculation and identifies the data it needs.

```mermaid
flowchart LR
  Field["Stored Field"] -->|supplies input to| Expression["Model Expression"]
  Relation["Relation aggregate"] -->|supplies input to| Expression
  Expression -->|computes| Derived["Derived Field"]
  Query["Query / View"] -->|can request| Derived
  Policy["Graph-read policy"] -->|authorizes the value and its dependencies| Derived
```

## Example · Available seats in Classroom

`Course.availableSeats` subtracts the number of related students from the
course's capacity. The declaration uses the stored `capacity` Field and the
`students` Relation as dependencies.

```ts
availableSeats: field.derived(
  field.nonNegativeInteger(),
  ({ capacity, students }) => capacity - students.count(),
),
```

The result reflects the data read by the Query. A transfer can change the
student count, and the next read can compute a different value from the new
membership. The Classroom transfer enforces capacity separately within its
atomic operation.

## Read shape, authority and storage

A [[ontahi.model.query|Query]] or [[ontahi.model.view|View]] can request the
derived value. Evaluation resolves the dependencies through the Data Graph.
Graph-read policy must authorize the value and each dependency used to compute
it. Reflection exposes those dependencies to runtime and authoring tools.

Writes target the underlying state through [[ontahi.model.command|Commands]].
The derived value has no writable slot or physical mapping of its own.
