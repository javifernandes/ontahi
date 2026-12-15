---
id: ontahi.model.event
kind: concept
title: Event
parent: ontahi.model
status: active
horizon: now
supports:
  - ontahi.model.reaction
  - ontahi.model.applied-mutation-outcome
  - ontahi.runtime-capability-model
relatedPlans:
  - ontahi://plans/167-durable-task-subject-discovery-and-lifecycle-reactions
  - ontahi://plans/146j-first-class-events-runtime-protocol-gate
  - ontahi://plans/146l-event-brokers-egress-and-processing
  - ontahi://plans/146m-managed-http-event-egress
  - ontahi://plans/142h-distributed-execution-topologies
  - ontahi://plans/160-semantic-modules-composition-and-system-boundaries
---

## Definition

A Domain Event declaration names a fact that an application can publish. It gives
that fact a stable id, a version, documentation and a typed payload. Publication
creates an occurrence of the fact, which the runtime can deliver to subscribers.

```mermaid
flowchart LR
  Declaration["Event declaration"] -->|defines identity and payload for| Emission["Event emission"]
  Reaction["Reaction"] -->|can produce| Emission
  Emission -->|accepted by the Event Runtime as| Occurrence["Event occurrence"]
  Occurrence -->|presented to each subscriber as| Delivery["Event delivery"]
```

## Example · StudentCourseAssigned

The application registers this declaration through `ontahi({ events })`. A
[[ontahi.model.reaction|Reaction]] can emit it after the assignment is applied.

```ts
const StudentCourseAssigned = event.define({
  id: 'StudentCourseAssigned',
  version: 1,
  description: 'A student was assigned to a course.',
  payload: graphSchema.object({
    student: graphSchema.ref(Student),
    course: graphSchema.ref(Course),
  }),
});
```

An accepted occurrence includes its own identity and, in this case, the identity
of the [[ontahi.model.applied-mutation-outcome|Applied Mutation Outcome]] that
caused it.

```json
{
  "kind": "event-occurrence",
  "occurrenceId": "event-1",
  "eventId": "StudentCourseAssigned",
  "eventVersion": 1,
  "occurredAt": "2026-10-12T00:00:00.000Z",
  "payload": {
    "student": { "kind": "entity-ref", "entityName": "Student", "locator": { "id": "student-1" } },
    "course": { "kind": "entity-ref", "entityName": "Course", "locator": { "id": "course-1" } }
  },
  "causation": {
    "kind": "mutation-outcome",
    "outcomeId": "outcome-1",
    "rootOutcomeId": "outcome-1"
  }
}
```

## Declaration, emission, occurrence and delivery

Calling a declaration's typed emitter produces a canonical JSON-safe Event Emission intent. The
application validates its registered identity, exact version, payload schema, and JSON safety again
at the runtime boundary. Exact integer matching is the first compatibility rule; schema migration,
fingerprints, and cross-version delivery require evidence from a retained runtime before becoming
part of the contract.

An Event Occurrence is the immutable fact accepted by the configured Event Runtime. It has one
occurrence identity, runtime-assigned time, declaration identity and version, payload, and bounded
causal provenance. A mutation-caused occurrence reuses the Applied Mutation Outcome identity chain
(`outcomeId`, `rootOutcomeId`, and optional `parentOutcomeId`) without embedding the command or live
runtime objects. An operation-caused occurrence preserves the current operation scope. Provider
credentials and Principals are not copied into the semantic envelope.

An Event Delivery is one presentation of that occurrence to one subscription. Fan-out preserves
the occurrence identity and assigns a distinct delivery and subscription identity to each
subscriber. Subscriber failure neither retracts the occurrence nor prevents other subscribers from
running. Cancellation prevents future delivery to that subscription.

## Runtime guarantees

Core's default Event Runtime is process-local and in-memory. It provides live subscription,
awaited concurrent fan-out, cancellation, bounded subscriber delivery time, and rejection on
overflow. The adapter explicitly provides no retention, replay, durable acceptance, durable delivery,
acknowledgement,
deduplication, atomic publication, restart guarantee, or exactly-once guarantee. A stronger adapter
must advertise only guarantees it actually implements.

The opt-in PostgreSQL and MySQL Event Runtimes provide independent stronger implementations. Each
retains occurrences and stable subscription definitions, matches an optional JSON correlation
subset, materializes one delivery per subscription and occurrence, and leases claims atomically.
Release or lease expiry preserves delivery identity and increments its attempt; acknowledgement
prevents another claim. Registration matches already-retained occurrences, so
occurrence-before-subscriber and subscriber-before-occurrence have the same result. Runtime
recreation retains pending claims and deliveries without retaining a JavaScript callback or stack.

This proof does not yet claim general cursor replay or atomic publication with a Data Graph
transaction. Both SQL runtimes report those capabilities as false. Core's
`requireDurableEventDelivery` fails early when a consumer requires retention, durable acceptance,
durable delivery, acknowledgement, and the claim API but the selected runtime cannot supply them.
The shared conformance verifier is the adapter-author boundary for these lifecycle invariants.
Passing it against two different locking and JSON implementations is evidence that the semantic
contract does not depend on PostgreSQL mechanics.

## Durable waits

The Vercel Workflow Task adapter consumes that same durable boundary for Event waits. It registers
the canonical stable waiter subscription, uses durable workflow sleeps between claims, and asks
Task Storage to atomically claim the wait before acknowledging the Event delivery. The execution
step receives the ordinary Event Occurrence; Vercel hook or workflow identities do not enter the
Event model. Timeout and cancellation end the subscription without deleting the retained
occurrence.

## Commit and causation

Mutation Reactions enter the Event Runtime only from the existing Unit of Work post-commit queue.
Rejected and rolled-back mutations create no occurrence. Publication or subscriber failure after
commit cannot retroactively roll back domain state. Operation Effect Intents use the same built-in
interpreter. Existing raw `emit-event` values continue through an explicitly configured legacy
effector during migration, while typed Event emissions require no application-owned effector.

## Live observation

The browser projection is a negotiated live Runtime Protocol session capability, not a durable
Event family or history API. `event-observe` and `event-unobserve` bind a reflected declaration
through server-owned policy to the application subscription API. Delivery frames preserve the
canonical occurrence and delivery identities plus an observation-scoped sequence. Unsubscribe or
disconnect cancels the live subscription; replay, automatic resubscription, durable claims, and
arbitrary predicates are not implied.

## Ingress, egress and federation

External facts enter through the HTTP-neutral Event ingress boundary. A provider authenticates and
normalizes the original request, after which the explicit default-deny route and registered Event
declaration validate provider, channel, version, payload, correlation, and JSON safety. Rejected or
ignored deliveries do not become occurrences. Express and Next.js are host projections of this
same boundary.

Event ingress, external Event egress, and cross-runtime Event delivery are separate bindings.
Ingress turns an external delivery into a canonical occurrence. External egress matches that
occurrence against application-admitted subscriptions and projects it into webhook, queue, broker,
or provider attempts for systems that do not share Ontahí semantics. Federated delivery preserves
the canonical Event and subscription identities between identified Ontahí runtimes or graph
segments. A shared transport technology does not make those authority and lifecycle boundaries the
same.

Semantic Modules may publish and subscribe to Events, but Events are not the universal Module
integration mechanism. Cross-Module Relations preserve domain structure and direct Operation
invocation preserves request/result semantics. A System Boundary may present these bindings in one
cohesive application interface while retaining their different identities, lifecycles, authority,
and failure behavior.

## External delivery processing

Plan 146m is the first executable external-egress vertical. It reuses retained Event Deliveries and
their claim lifecycle, then adds an application-admitted destination, external payload projection,
transport attempt, outcome classification, and HTTP adapter. Destination credentials and signing
secrets remain environment Resources; the Event declaration remains transport-neutral.

The first transport-neutral kernel is now executable. A static typed egress subscription registers
through the durable Event Delivery capability. A bounded processor invocation claims at most one
delivery, validates its Event identity, resolves a named destination through host configuration,
projects a JSON-safe external body, and invokes an injected transport. Accepted outcomes
acknowledge; retryable outcomes and thrown attempt failures release the claim. The result exposes
safe occurrence, delivery, attempt, subscription, Event, and destination identities without the
projected body or resolved destination value.

Core does not own a polling loop, concurrency, backoff, shutdown, or HTTP mechanics. The host
schedules the one-claim processor. PostgreSQL and MySQL now persist delayed availability and
terminal failure through one provider-neutral settlement contract; the generic HTTP adapter lowers
real requests with stable identity headers and HMAC signing, and a SQL-backed receiver proof covers
retry, runtime recreation, and acknowledgement.

## Delivery inspection

The retained runtimes may also advertise a separate delivery-inspection capability. It returns a
caller-bounded snapshot for one subscription with current state, semantic identities, attempt count,
timestamps, lease expiry, and bounded failure reason. It excludes payload, correlation, causation,
claim identity, and worker identity. This capability is operational evidence only: it neither grants
client visibility nor implies retained attempt history, cursor traversal, replay, or a durable audit
log. Plan 158 remains the authority for later authorization, governance, and evidence disclosure.
