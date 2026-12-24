---
id: ontahi.authority-policies
kind: system-primitive
title: Authority And Policies
parent: ontahi
status: in-progress
horizon: now
supports:
  - ontahi
  - bookops
relatedPlans:
  - ontahi://plans/183-shared-authorization-expressions
  - ontahi://plans/161-authority-scoped-nested-view-materialization
  - ontahi://plans/153a-model-execution-security-and-authorization
  - ontahi://plans/158-semantic-execution-context-governance-and-evidence
  - ontahi://plans/180-semantic-runtime-infrastructure-and-control-plane
  - ontahi://plans/157-bartlett-consumer-ergonomics
  - bookops://plans/78-first-class-authorization-and-relationship-policies
  - bookops://plans/59-authority-scoped-domain-operations-over-the-data-graph
  - bookops://plans/92-authority-distribution-and-reconciliation-sandboxes
  - ontahi://plans/128f-remote-identity-scoped-entity-mutation-commands
migratedFrom: bookops://atlas/authority-and-policies
sourceCommit: 67713696
---

Authority And Policies cover who can do what, where authority lives, how relationships affect permissions, and how distributed or reconciled authority may work later.

Authorization begins with an authenticated Principal supplied by
[`Authentication And Principal`](./application-architecture-surface/authentication-and-principal.md),
but does not own session or identity-provider resolution.

Remote Entity writes are default-deny independently from Entity registration. The first bounded
policy opts into exact create/update/delete per Entity, allowlists both mutation and result Fields,
and requires the deliberately visible `scope: 'all'`. Authority-derived row scope is not a
read-then-write check: it must later become one atomic intersection with the exact mutation target.

Server-side atomic Operations can attach a relational Selection with
`update(...).guardedBy(targetRef, scope)`. The first shape accepts a canonical single-field
target and a belongs-to image whose source uses stored-field equalities. The transaction runtime
intersects the exact target with the Command's existing Selection and the policy. PostgreSQL locks
the qualifying source row in the same write statement. A guard miss is `authorization_denied`.
The binding fails closed outside a transaction runtime that supports guarded updates. This surface
is separate from the remote Entity Mutation protocol.

Graph Read policy distinguishes selecting, filtering, and ordering a Field. A readable scalar is
not necessarily authorized for ordering. When an otherwise authorized Query is rejected for its
ordering, the receiver preserves `access_denied` but identifies the requested Entity and Field in
a safe message and structured `ordering_not_allowed` detail. This applies to reads and observation;
it never reveals row-scope predicates, private dependency names, or executor failures. Missing
policies and other authorization failures retain a generic rejection. Static authoring reflection
is assistance, not evidence of effective authority.

Policy authoring may express these independent capabilities as typed select, filter and order
allowlists through `defineGraphReadPolicy`. That constructor lowers to the same canonical Field
policy consumed by the dispatcher; it does not infer permissions from application Queries or
weaken the default-deny boundary.

Graph Read authority scopes every population that crosses the receiver boundary. The root policy
scope is intersected with the caller Selection, while a `scope` carried by a nested Relation policy
node is intersected with that Relation's execution-only membership before ordering, limits, and
materialization. Projection permission and population authority remain separate: granting a View
path does not itself filter it, and private receiver scopes never enter the caller-owned portable
View AST. Reusing a target's full Graph Read policy as the Relation node gives direct roots and
nested materialization the same scope; omitting nested `scope` preserves an explicitly unscoped
Relation population for compatibility.

An opted-in Graph Read receiver can also scope a root with a relation image against registered
model definitions. That source may be private to the receiver. It confers no caller filtering,
projection, or traversal grants, and the intersection is evaluated by the read provider.

To-many targets outside scope are omitted, and nullable to-one targets become `null`. A required
to-one target that exists but is removed by nested authority rejects the read, preserving both the
security boundary and the declared non-null Relation contract.

Model-mediated invocation is an emerging consumer of this authority boundary. A resolved proposal
cannot grant permissions, replace the authenticated Principal, or turn model-visible graph scope
into write authority. Plan 153a owns prompt-injection and authorization hardening, including the
distinction between reading data, disclosing it to a model provider, and applying proposed effects.
This is deferred design work, not an implemented security guarantee.
