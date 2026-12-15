---
id: ontahi.model.field
kind: concept
title: Field
parent: ontahi.model.entity
status: active
horizon: now
supports:
  - ontahi.model.entity
  - ontahi.operation-contracts.operation-inputs
relatedPlans:
  - bookops://plans/79-graph-native-schema-dsl
  - ontahi://plans/76a-operation-input-constraints-and-client-validation
  - ontahi://plans/125-ontahi-reference-fields
  - ontahi://plans/122-ontahi-developer-book
  - ontahi://plans/142f-virtual-derived-fields-and-classroom-capacity
migratedFrom: bookops://atlas/model/field
sourceCommit: 67713696
---

## Definition

A Field names a value in an [[ontahi.model.entity|Entity]]. Its schema describes the
value's type, optionality and constraints. That contract remains available for validation,
reflection and reuse while storage adapters choose their own physical representation.

```mermaid
flowchart LR
  Entity["Entity"] -->|declares| Field["Field"]
  Field -->|describes| Schema["Value schema<br/>Type, optionality, constraints"]
  Field -->|can carry| Ref["Ref"]
  Field -->|can derive a value from| Expression["Model Expression"]
  Field -->|schema can be reused in| Input["Operation input"]
```

Explore [[ontahi.model.value|Value]], [[ontahi.model.ref|Ref]],
[[ontahi.model.model-expression|Model Expression]], and
[[ontahi.operation-contracts.operation-inputs|Operation Inputs]].

## Value contract

The schema defines which values a Field admits. A Field can also contribute to
[[ontahi.model.identity-and-locator|identity]] when the Entity declares it for that role
or follows the conventional `id: field.id()` form. Other Fields describe state without
identifying the instance.

## Declared forms

| Form                                          | What the Field expresses                              | How it is obtained                                                                                |
| --------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Stored Field                                  | A value carried by the Entity                         | The storage adapter reads its configured representation.                                          |
| Reference Field                               | A portable Ref to another Entity                      | The Entity carries the Ref. A Query may follow the named Relation to materialize the target.      |
| [[ontahi.model.derived-field\|Derived Field]] | A value defined by an expression and its dependencies | The runtime evaluates it on read. It is read-only and has no physical storage mapping of its own. |

Reference is a semantic role. A stored Reference Field can also supply a named
[[ontahi.model.relation|Relation]], as in `list: field.ref(TodoList)`. The Ref identifies
the target. Materializing the target is a graph read.

## Derived Fields

A [[ontahi.model.derived-field|Derived Field]] can participate in Entity records, Views, Queries, schemas and reflection.
Its declared dependencies inform evaluation, and graph-read policy must allow both the
projected value and the Field or Relation-aggregate evidence it requires.

## Reuse in Operation inputs

An operation can reuse the Field contract when its input means the same thing as the
Entity property. For example, the `name` accepted by a rename operation can reuse the
same type and validation as the Entity's name.

```ts
rename: operation({
  input: O.object({
    list: self.one(),
    name: self.fields.name,
  }),
});
```

The [[ontahi.model.domain-operation|Domain Operation]] owns the behavior and authority
to rename. The Field supplies the value contract that validation, generated clients and
reflective tools can reuse.
