---
id: ontahi.model.unit-of-work
kind: concept
title: Unit Of Work
parent: ontahi.model
status: active
horizon: now
relatedPlans:
  - ontahi://plans/74a-unit-of-work-runtime-scope
  - ontahi://plans/139a-composable-data-graph-transactions
  - ontahi://plans/139b-transaction-scoped-unit-of-work
  - ontahi://plans/74b-schema-native-operation-refs
  - ontahi://plans/139d-postgres-classroom-transfer
  - ontahi://plans/142c-reflected-atomic-operation-execution
  - ontahi://plans/142d-existing-operation-refs
  - ontahi://plans/146j-first-class-events-runtime-protocol-gate
  - ontahi://plans/179-browser-local-operation-runtime
---

## Definition

A Unit of Work is the execution scope shared by a top-level
[[ontahi.model.operation-invocation|Operation Invocation]] and normally its nested
operations. It coordinates scoped resources, Ref resolution and mutation reporting.
Independent invocations get separate scopes. An [[ontahi.execution-host|Execution Host]] establishes the scope
in Node or in the browser. When the active Data Graph runtime supports compositional
transactions, a transaction installs its scoped runtime in a child Unit of Work.

```mermaid
flowchart LR
  Invocation["Operation Invocation"] -->|runs in| Scope["Unit of Work"]
  Scope -->|memoizes| Ref["Ref resolution"]
  Scope -->|with provider support can open| Transaction["Transaction child scope"]
  Transaction -->|selects the runtime for| Work["Queries and Commands"]
  Transaction -->|releases after commit| Queue["Reactions and Event intents"]
```

## Example · Assigning a student within a transaction

With the application runtime in scope, the bound Refs below construct a
[[ontahi.model.command|Command]]. The explicit `.run()` executes it in the child
scope. Commit lets the registered [[ontahi.model.reaction|Reaction]] emit
`StudentCourseAssigned`. Rollback discards the queued Reaction.

```ts
const course = application.graph.entities.EventCourse.refById('course-1');
const student = application.graph.entities.EventStudent.refById('student-1');

const assignment = application.app.graph.transaction(course.students.add(student).run());
```

## Node and browser execution

Node and the browser-local Operation host use the same Core Unit of Work implementation.
Node finds the active scope through its operation context. The browser host scopes it
with Effect's `FiberRef`. The [Gratitude Journal pilot](../../../plans/current/179-browser-local-operation-runtime.md)
exercises the same immediate Operation declarations in both hosts. An append and its
nested Operation share one eligible Ref lookup, while separate top-level invocations
get independent scopes.

The pilot covers immediate Operations and explicit mutation reporting. The transaction
and after-commit behavior described below depends on the capabilities of the active host
and Data Graph provider.

## Identity and Ref resolution

`UnitOfWork.refs` is the invocation-scoped identity map for resolved Refs. Its key combines normalized
portable Ref identity, resolver identity, and execution identity (`principal` plus `cacheScope`),
keeping distinct projections and authorization boundaries separate even when nested invocation
contexts share runtime resources. Effect-valued resolvers are memoized at execution time, including
in-flight work. Repeated explicit `book.resolve()` calls on a schema-native Operation input in one
scope therefore reuse one authorized Query result; separate top-level invocations do not.

An `existingRef` input uses that same store automatically. Several fields carrying the same Ref and
resolver materialize once in the UnitOfWork, while each body value preserves the original portable
identity as `.ref`. This is a resolution requirement on an immediate Operation input, not a
cross-request identity map or permission shortcut.

The UnitOfWork does not authorize or materialize a Ref by itself. Application Ref resolvers still
build Queries and execute them through the active Data Graph runtime and graph-read policy. The
store only retains their result. Ordinary Operation code uses `book.invalidate()` and
`book.refresh()` rather than reaching through `app.runtime.unitOfWork`; the lower-level
`refs.invalidate(ref)` capability remains the mechanism beneath those methods. Automatic
Command-driven invalidation remains future work until Ontahi has declared evidence for affected
Ref identities.

## Resources and child scopes

The first implemented facade exposes the current scope's typed resource API. Repeated access over
the same resource map returns the same UnitOfWork identity. A child UnitOfWork starts with inherited
resource values but owns a distinct map, so a local override does not mutate its parent or a
concurrent sibling.

## Transaction scope

A database transaction is one possible child UnitOfWork lifetime; it is not another name for
UnitOfWork. The lower-level `app.graph.transaction(effect)` API asks the current Data Graph runtime
for its optional transaction capability. A Domain Operation normally expresses the semantic
guarantee with `operation.atomic({...})`, allowing its runner to establish the same boundary before
evaluating requirements, checks, or body code. Either path installs the returned connection-scoped
runtime only in an isolated child UnitOfWork. Bound Queries and explicit Command `.run()` calls
discover that runtime from context, including normally nested Operations. The child starts with a
fresh Operation-result cache so reads observed before rollback cannot leak into its parent. Success,
typed failure, and defect all restore the parent scope.

## Atomic operation example

The provider-backed Classroom proof exercises that boundary from an atomic Domain Operation.
`Student.transfer(...)` declares three `existingRef` participants, conditionally changes one
Relation, and receives no transaction runtime parameter or manual `resolve()` calls. Its
`Course.students` count constraint reuses that transaction context, serializes contenders on the
destination Course, and rejects prospective membership before changing the edge. The virtual
capacity Fields then observe the committed Relation state; no counter rows are coordinated by the
Operation body.

Command construction remains pure and portable. Entering a UnitOfWork or transaction never makes
construction execute a Command implicitly. The explicit execution marker is `.run()`; context only
chooses which runtime performs it.

## Provider capabilities

Supabase/PostgREST can participate in the ordinary UnitOfWork resource and future Ref-resolution
scope, but multiple client requests cannot share database rollback. Its individual Relationship
Command RPCs remain atomic while contextual compositional transaction work fails before evaluation
when the active runtime does not advertise the capability.

A Supabase application can host a PostgreSQL transaction-capable runtime beside PostgREST
on the same database. In the [177b proof](../../../plans/backlog/177b-shared-storage-unit-of-work.md#177b1-supabase-server-connection),
the server runtime advances the Entity checkpoint and acknowledges the retained Event in one
transaction under a dedicated role. Public Graph requests continue through PostgREST under
its own role and row-level policies.

The [PostgREST-only checkpoint worker](../../../plans/backlog/177b-shared-storage-unit-of-work.md#shared-checkpoint-persistence-contract)
uses the same fenced execution driver as the direct SQL worker. Its claim RPC owns the
transaction that settles a pending Event and advances the checkpoint. Subsequent
checkpoint loads and writes validate the lease on the server.

Child UnitOfWorks own fresh Ref-resolution stores. A transaction therefore cannot leak values read
through its scoped runtime into the restored parent after commit or rollback. Durable workflow
steps and browser/client normalized caches remain separate future boundaries; the server store is
neither cross-request cache nor hidden property-triggered I/O.

## After commit

The UnitOfWork also owns the transaction-local post-commit queue used by Reactions and typed Event
emissions. Mutation-caused Event intents retain portable Applied Mutation Outcome causation while
the transaction is pending. Commit drains the queue against the restored parent runtime; rejection
or rollback discards it. This provides local commit-before-occurrence ordering, not a durable
outbox, atomic Data Graph/Event persistence, or exactly-once publication.
