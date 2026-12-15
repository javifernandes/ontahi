---
id: ontahi.model.relation
kind: concept
title: Relation
parent: ontahi.model
status: active
horizon: now
supports:
  - ontahi.domain-topology-graphos
relatedPlans:
  - ontahi://plans/71a-ontahi-relations-model-research
  - ontahi://plans/125-ontahi-reference-fields
  - ontahi://plans/131-ontahi-relationship-semantics
  - ontahi://plans/131a-relationship-command-delta-core-experiment
  - ontahi://plans/131b-conditional-to-one-transition
  - ontahi://plans/128c-relationship-command-wire-protocol
  - ontahi://plans/128d-relationship-command-policy-dispatcher
  - ontahi://plans/128e-relationship-command-runtime-routing
  - ontahi://plans/135-applied-mutation-outcomes-and-reactions
  - ontahi://plans/135a-selection-valued-many-to-many-core
  - ontahi://plans/136-relation-constraints-and-eligibility
  - ontahi://plans/136a-portable-participant-eligibility-core
  - ontahi://plans/136b-many-to-many-participant-eligibility
  - ontahi://plans/136c-postgres-direct-relation-compare-and-set
  - ontahi://plans/136d-supabase-direct-relation-compare-and-set
  - ontahi://plans/136e-postgres-relation-participant-eligibility
  - ontahi://plans/136f-supabase-relation-participant-eligibility
  - ontahi://plans/136g-portable-relationship-command-outcomes
  - ontahi://plans/136h-authority-serialized-relation-count-constraints
  - ontahi://plans/137-reflected-relation-affordances
  - ontahi://plans/137a-read-only-relation-explorer
  - ontahi://plans/139-relations-lifecycle-release-proof
  - ontahi://plans/139a-composable-data-graph-transactions
  - ontahi://plans/139b-transaction-scoped-unit-of-work
  - ontahi://plans/139c-executable-classroom-lifecycle-proof
  - ontahi://plans/139d-postgres-classroom-transfer
  - ontahi://plans/139e-relations-developer-documentation
  - ontahi://plans/139f-relations-lifecycle-release-rehearsal
  - ontahi://plans/142c-reflected-atomic-operation-execution
  - ontahi://plans/145-ordered-relations-and-sequence-commands
migratedFrom: bookops://atlas/model/relation
sourceCommit: 67713696
---

## Definition

A Relation names a connection between two [[ontahi.model.entity|Entities]]. Its definition
describes which participants can be connected and how that connection can be traversed.
A relationship fact records which instances are connected. A storage adapter maps those
facts to its own representation, such as a foreign key or join table.

```mermaid
flowchart TB
  Source["Source Entity"] --- Relation["Relation<br/>Cardinality, order, constraints"]
  Relation --- Target["Target Entity"]
  Relation -->|determines available verbs| Command["Relationship Command"]
  Command -->|if validated and applied| Delta["Applied change<br/>Added, removed, or moved facts"]
  Delta -->|after commit| Reaction["Optional Reaction"]
```

Explore [[ontahi.model.entity|Entity]], [[ontahi.model.command|Relationship Commands]],
and [[ontahi.model.reaction|Reactions]].

## Endpoints and cardinality

A direct Relation carries a canonical identity across its endpoints. A Reference Field such
as `TodoItem.list` can hold a portable [[ontahi.model.ref|Ref]] and also serve as the
named to-one edge for a Query. A named inverse, such as `TodoList.items`, exposes the same
connection from the other direction. The declaration determines cardinality and whether
the to-one endpoint can be empty. A binary many-to-many Relation can represent membership
directly when the connection has no data or lifecycle of its own.

## Reading a Relation

A Ref identifies a participant without loading its data. A [[ontahi.model.selection|Selection]]
can traverse a named Relation to select related participants. A Query can materialize
those participants when their attributes are needed. Where more than one Relation joins the
same pair of Entity types, the caller specifies the edge. An ordered Relation can supply
natural traversal order, which an explicit Query sort can override.

## Built-in structural commands

The runtime exposes cardinality-specific verbs through a bound Ref. These verbs construct
portable [[ontahi.model.command|Relationship Commands]] that change the relationship facts.
The available commands depend on the endpoint's kind, cardinality and order. Nullability
constrains whether clearing a target is valid. Eligibility and other constraints govern which
changes the runtime can apply.

```ts
student.currentCourse.assign(course);
course.students.add(student);
```

These two Classroom expressions establish the same connection from opposite endpoints.

| Endpoint                  | Command                                        | Meaning                                                                                             |
| ------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| To one                    | `student.currentCourse.assign(course)`         | Set or replace the target. An optional `ifCurrent` checks which target can be replaced.             |
| Clearable to one          | `student.currentCourse.clear()`                | Remove the current connection.                                                                      |
| To many                   | `course.students.add(student)`                 | Establish membership. For an inverse of a to-one edge, this sets the forward endpoint.              |
| To many                   | `course.students.remove(student)`              | Remove the named member's connection. It must preserve a concurrent reassignment to another course. |
| Supported ordered to many | `move`, `append`, `prepend`, `before`, `after` | Reposition an existing member using the sequence boundary or a stable Ref anchor.                   |

`assign` and `add` can express the same canonical `link` action from different endpoints.
`clear` and `remove` express `unlink` with different preconditions. Commands stay
separate from execution. A bound command's `.run()` uses the active Data Graph runtime.
Reflection describes available structural verbs. Execution still checks capabilities and policy.

### Ordered and unordered membership

An unordered collection exposes membership changes such as `add` and `remove`.
An ordered inverse `hasMany` backed by a required Reference Field exposes a different
command surface at that endpoint: `move` and its positioning forms. Those commands
reorder an existing member of the same collection. Assigning a new parent is a change
of relationship fact through the forward endpoint.

Replacing a to-one target uses `assign(next, { ifCurrent: previous })` when it must
preserve a precondition. The built-in collection commands work on participants and
positions. Replacing an entire collection is a separate contract that would need to
define its concurrency and consistency guarantees.

## Integrity and outcomes

Execution checks participants, cardinality, declared eligibility and applicable preconditions
at the mutation boundary. An applied command records the exact delta, including an empty
delta for an idempotent application. A stale conditional action can produce a typed conflict
or an explicitly requested `not-applied` result. Those outcomes let a caller distinguish
a successful application from a skipped change.

A [[ontahi.model.domain-operation|Domain Operation]] can coordinate relationship commands
with other required work. For example, Classroom's `Student.transfer` applies a conditional
reassignment in an atomic boundary. A [[ontahi.model.reaction|Reaction]] can respond to
applied evidence after commit. Work required for the primary invariant belongs in the
mutation or transaction boundary.

## Direct relations and association entities

Removing a direct connection leaves its endpoint Entities intact. An association with its
own identity, fields or lifecycle can instead be modeled as an
[[ontahi.model.entity|Entity]]. For example, deleting an Enrollment removes that Enrollment
instance, while the Student and Course remain. The two models can expose similar traversal
facts. Their write contracts differ.

## Examples and implementation evidence

- [Relations in the Ontahí developer guide](../../../docs/developers/02-core-concepts/03-relations.md)
  walks through Todo and Classroom, including conditional assignment and the Enrollment example.
- [Relations Lifecycle Release Proof](../../../plans/done/139-relations-lifecycle-release-proof.md)
  records the lifecycle and provider evidence. The linked command, constraints, reflection and
  ordered-sequence Plans retain their implementation checkpoints and support limits.
