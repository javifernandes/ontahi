---
id: ontahi.model.command
kind: concept
title: Command
parent: ontahi.model
status: active
horizon: now
supports:
  - ontahi.model.selection
  - ontahi.data-graph-execution-routing
relatedPlans:
  - bookops://plans/53-entity-targets-and-mutations
  - bookops://plans/55-runtime-agnostic-data-graph-and-pluggable-adapters
  - ontahi://plans/116-ontahi-selection-model
  - ontahi://plans/121-ontahi-direct-postgres-adapter
  - ontahi://plans/128-ontahi-data-graph-execution-bridge
  - ontahi://plans/128f-remote-identity-scoped-entity-mutation-commands
  - ontahi://plans/128g-supabase-exact-entity-mutation-commands
  - ontahi://plans/138a-client-entity-mutation-authoring
  - ontahi://plans/138b-conditional-exact-entity-mutations
  - ontahi://plans/155-declarative-basic-entity-mutations
  - ontahi://plans/146-ontahi-runtime-protocol
  - ontahi://plans/122-ontahi-developer-book
migratedFrom: bookops://atlas/model/command
sourceCommit: 67713696
---

## Definition

A Command describes a change to [[ontahi.model.entity|Entity]] state independently of
the storage provider. It carries the target and the requested change. An Entity
Command may describe an insert, upsert, update or delete, with any required
cardinality and returned shape. A Relationship Command changes association facts
defined by a [[ontahi.model.relation|Relation]].

```mermaid
flowchart LR
  Selection["Selection"] -->|targets a set for| Command["Command"]
  Ref["Ref"] -->|targets an exact instance for| Command
  Command -->|changes state of| Entity["Entity"]
  Operation["Domain Operation"] -->|can coordinate| Command
  Work["Unit of Work"] -->|provides the execution scope for| Command
  Command -->|when applied can produce| Outcome["Applied Mutation Outcome"]
```

Explore [[ontahi.model.selection|Selection]], [[ontahi.model.ref|Ref]],
[[ontahi.model.domain-operation|Domain Operation]], [[ontahi.model.unit-of-work|Unit of Work]],
and [[ontahi.model.applied-mutation-outcome|Applied Mutation Outcome]].

## Targets and construction

Selections expose the common fluent form directly:

```ts
await staleItems.update({ archived: true }).run();
await selectedItems.delete().run();
```

The Selection already carries its Entity and membership, and a `one` contract already carries its
cardinality, so the Command need not reconstruct those facts through `commands.where(...)` or
repeat `updateOne` in ordinary cases. The lower-level builder remains available for multi-step
operation implementations.

## Domain behavior and execution scope

A [[ontahi.model.domain-operation|Domain Operation]] names domain behavior and may
coordinate several Commands, enforce invariants, or manage effects and lifecycle.
Command construction is pure. An explicit `.run()` executes a bound Command.
In server operation code, the active [[ontahi.model.unit-of-work|Unit of Work]]
can supply the transaction-scoped runtime, when the operation establishes that
boundary and the provider supports it.

## Applied changes

The Command describes the requested change. An
[[ontahi.model.applied-mutation-outcome|Applied Mutation Outcome]] records what the
runtime applied on supported paths, including exact Entity or Relationship deltas.
Inside a transaction, application is local to that transaction until commit.
Registered Reactions for those changes run after the transaction commits.

## Exact remote writes and authority

The first generic remote write uses the narrower portable Entity Mutation Command rather than
transporting arbitrary Selection Commands. It expresses create or an exact Ref-targeted
update/delete and returns one exact Entity Mutation Delta. At the server boundary, policy must opt
in the Entity, action, mutable Fields, returned Fields, and row scope; registration alone grants
nothing. Generated client Entity facades now author that same contract as `Entity.create(values)`,
`ref.update(values)`, and `ref.delete()`. A runtime-bound facade adds a non-enumerable `.run()` while
the serialized Command and Ref remain data-only. `mutateEntity(Entity)` remains the lower-level
constructor. An update/delete delta carries the exact Ref targeted by its Command; provider and
remote boundaries reject a fact for another Ref even when the Entity name matches. Bulk affected
sets, upsert, and authority-derived atomic scopes remain later work.
Direct Supabase execution lowers this same focused command
through one PostgREST mutation, declared Entity/Ref mappings, and exact returning cardinality under
the project's grants and RLS; this does not imply multi-command rollback.

## Conditional writes

Exact Ref-targeted update/delete may carry an `if` equality condition over stored Entity Fields.
The runtime combines identity and condition with the mutation atomically: one PostgreSQL statement,
one filtered Supabase request, or one in-memory mutation boundary. A zero-row result becomes the
single authority-safe `entity_mutation_condition_not_met` rejection; it does not classify the
target as missing, changed, replaced, or policy-hidden. Remote policy allowlists condition Fields
separately from writable and returned Fields. Conditional Commands use a fail-closed protocol
version so an older receiver cannot discard the condition and execute an unconditional mutation.

## Reflected authoring

An Entity Mutation Command policy also reflects one neutral authoring affordance per allowed
create, update, or delete action. It combines the exact target and optional Selection permissions
with policy-bounded writable and condition Fields while retaining each Field's schema, presence,
nullability, default, generation, and reference semantics. This reflection is advisory: dispatch
still parses, authorizes, and executes every submitted Command against the live receiver policy.
