---
id: ontahi.model.entity
kind: concept
title: Entity
parent: ontahi.model
status: active
horizon: now
supports:
  - ontahi.domain-topology-graphos
  - bookops.model
typeOf:
  - spec-workstream-atlas.atlas-model.entity
relatedPlans:
  - ontahi://plans/168-atlas-semantic-item-type-reconciliation
  - atlas://plans/146-package-manifest-and-classroom-model
  - ontahi://plans/71-ontahi-bookops-semantic-model-convergence
  - ontahi://plans/71a-ontahi-relations-model-research
  - bookops://plans/71b-unified-entity-capability-lift
  - ontahi://plans/77-domain-topology-and-graphos-layers
  - bookops://plans/79-graph-native-schema-dsl
  - ontahi://plans/116-ontahi-selection-model
  - ontahi://plans/122-ontahi-developer-book
  - ontahi://plans/125-ontahi-reference-fields
  - ontahi://plans/131-ontahi-relationship-semantics
  - ontahi://plans/131a-relationship-command-delta-core-experiment
  - ontahi://plans/152-discriminated-entity-variants
exemplars:
  - bookops.model.book
  - bookops.model.paragraph
  - spec-workstream-atlas.access-identity.workspace.invitation
migratedFrom: bookops://atlas/model/entity
sourceCommit: 67713696
---

## Definition

An Entity names a kind of thing in the domain whose instances have
[[ontahi.model.identity-and-locator|identity]]. It gives the model a place to describe
what those instances know, how they relate to other things, and what behavior belongs
to them. A [[ontahi.model.selection|Selection]] describes membership within an Entity's
population.

```mermaid
flowchart LR
  Identity["Identity and Ref"] -->|identify an instance| Entity["Entity"]
  Entity -->|describes data with| Field["Fields"]
  Entity -->|connects through| Relation["Relations"]
  Command["Commands"] -->|change state| Entity
  Entity -->|exposes behavior through| Operation["Domain Operations"]
  Operation -->|preserve| Invariant["Invariants"]
```

Explore [[ontahi.model.identity-and-locator|Identity and locators]],
[[ontahi.model.field|Fields]], [[ontahi.model.relation|Relations]], [[ontahi.model.command|Commands]], and
[[ontahi.model.domain-operation|Domain Operations]].

## Identity and references

Identity determines when two references denote the same instance. A locator says how
to refer to or find it. An exact, required `id: field.id()` gives an Entity the
conventional `refById` locator and default identity. Alternate locators can coexist
with that convention. Composite or nonconventional identities are declared explicitly.

```ts
const TodoList = entity({
  name: 'TodoList',
  fields: {
    id: field.id(),
    name: field.nonEmptyString({ trim: true }),
  },
});
```

A derived value can have an address for caching and invalidation. That address is
separate from an Entity instance's identity.

## Data and relations

[[ontahi.model.field|Fields]] describe what an instance carries. A
[[ontahi.model.relation|Relation]] names how it connects to another Entity, including
the target and cardinality. For example, `TodoItem.list` identifies the list a task
belongs to. A reference Field can carry a typed Ref. A storage adapter can map that Ref
to its own foreign-key representation.

When an association has identity, data and a lifecycle of its own, it can be modeled
as an Entity. An Enrollment can carry a start date and status alongside its Student
and Course participants. A direct Relation can express membership with fewer parts
when the association itself has no such lifecycle.

## Commands, operations, and invariants

A [[ontahi.model.command|Command]] describes a change to Entity state independently of the
storage provider. It identifies the affected Entity instances and the desired mutation. The
active runtime interprets it using the configured persistence capability.

A [[ontahi.model.domain-operation|Domain Operation]] names a behavior in domain terms.
Its contract can expose the participants, applicability, outcome and effects. Completing
a TodoList, for example, describes a domain change that can be invoked from different
surfaces. Invariants describe the conditions that valid changes must preserve. Authority,
durability and transaction guarantees belong to the relevant operation and runtime
boundaries.

## Classification and identity

A classified popula…115 tokens truncated…kops-chapter-variants.md) records
the adoption evidence.

## Examples in Atlas

- [[spec-workstream-atlas.access-identity.workspace.invitation|Workspace Invitation]]
  is a concrete Entity. Its Data, Relations, States, Operations and Invariants show
  how an invitation retains identity while its lifecycle changes. Follow its
  [[spec-workstream-atlas.access-identity.workspace.respond-to-invitation|Respond to Invitation]]
  interaction for the actor's path and evidence of the interface.
- [[bookops.model.book|Book]] and [[bookops.model.paragraph|Paragraph]] are examples
  from BookOps.

[[spec-workstream-atlas.atlas-model.entity|Entity Model v0 in Atlas]] describes how
structured Entity Items can project state and behavior views. The Workspace Invitation
example uses that format. This Item describes the Ontahí concept behind those examples.
