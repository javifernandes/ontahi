---
id: ontahi.model.reaction
kind: concept
title: Reaction
parent: ontahi.model.application
status: active
horizon: now
supports:
  - ontahi.model.applied-mutation-outcome
  - ontahi.model.operation-invocation
  - ontahi.model.event
relatedPlans:
  - ontahi://plans/135-applied-mutation-outcomes-and-reactions
  - ontahi://plans/135b-declarative-reaction-authoring-and-registration
  - ontahi://plans/132-durable-invocation-identity-and-idempotency
  - ontahi://plans/146j-first-class-events-runtime-protocol-gate
---

## Definition

A Reaction is an application rule that matches an
[[ontahi.model.applied-mutation-outcome|Applied Mutation Outcome]] and returns zero
or more follow-up intents. The matcher selects a change that already happened.
The intent describes what the runtime should do next.

```mermaid
flowchart LR
  Outcome["Applied Mutation Outcome"] -->|matches| Reaction["Reaction"]
  Reaction -->|can request| Command["Command"]
  Reaction -->|can request| Invocation["Operation Invocation"]
  Reaction -->|can emit| Event["Domain Event"]
```

## Example · Announcing a course assignment

The application registers this Reaction and the
[[ontahi.model.event|StudentCourseAssigned Event]]. The matcher observes additions
to `Course.students`. The canonical Command identifies the student as the source
and the course as the target of the underlying to-one Relation.

```ts
reaction
  .relationship(Course, 'students')
  .added({ id: 'student-course-assigned', delivery: 'inline' })
  .emit(StudentCourseAssigned, outcome => ({
    student: outcome.command.source,
    course: outcome.command.target!,
  }));
```

## Registration and intent

Reactions belong to the application/runtime model rather than to arbitrary Entity-field or Relation
callbacks. Their follow-up Commands and Operation Invocations pass through normal validation,
authorization, causality, and execution boundaries.

Opaque executable effects may remain as a compatibility escape hatch, but they are not portable
Reaction semantics: they cannot be serialized, reflected, remotely interpreted, or inspected as
intent.

## Delivery and interpretation

Delivery policy is independent from the follow-up intent. Inline and best-effort delivery may
attempt local interpretation after application. Durable delivery submits a serializable envelope to
a runtime capability and reports acceptance separately from execution. Acceptance means the
runtime took responsibility for the intent; it does not mean the follow-up has completed.

The first portable intent vocabulary includes Relationship Commands, Operation Invocations, and
Domain Events. Each is interpreted through its normal runtime capability so a Reaction does not
bypass validation or authorization. Durable envelopes accept only JSON-safe intent and never carry
opaque executable functions.

Typed Event authoring now lowers through the registered Event declaration to the built-in Event
interpreter. Reaction `delivery` still governs Reaction scheduling and durable intent acceptance;
the Event Runtime separately states occurrence and subscriber-delivery guarantees. Existing raw
`emit-event` values may use an explicitly registered legacy effector during migration, but a typed
Event does not require one.

## Commit and failure

For mutation-caused Events, the Unit of Work defers the complete Reaction interpretation of the
Applied Mutation Outcome until the owning transaction commits. Event Runtime acceptance and
publication therefore also happen after commit. Rollback and rejection run no Reaction and produce
no occurrence. Publication or subscriber failure after commit remains follow-up evidence and
cannot reverse the applied mutation.

## Relationship matchers

Applications register Relationship Reactions through `ontahi({ reactions })`. The
`reaction.relationship(Entity, relationName).added(...)` and `.removed(...)` factories normalize
forward and inverse authoring to the canonical Relation identity. Their `.react(...)`, `.emit(...)`,
and `reaction.intent` helpers produce the existing execution IR; Relation reflection remains free
of executable callbacks. Deferred registration is evaluated once after Entity references resolve,
then non-empty unique ids and canonical matchers are fixed for the application lifetime.

## Execution results

A bound Relationship Command returns `{ status: 'applied', outcome, reactions }` at the application
surface while provider runtimes continue to return the exact Relationship Delta. Root provider
failure remains in the Effect error channel. Reaction evaluation or follow-up failure remains
evidence attached to the applied result instead of retroactively failing the parent.

Inside a compositional Data Graph transaction, application registration does not run a Reaction
against an uncommitted fact. Ontahi records the transaction-local outcome and queues interpretation
on the child UnitOfWork. A successful provider commit drains that queue against the restored parent
runtime before the outer transaction returns; rollback discards it. This is local after-commit
ordering, not a durable outbox or an exactly-once guarantee.
