---
id: ontahi.data-graph-execution-routing
kind: system-primitive
title: Data Graph Execution Routing
parent: ontahi.application-architecture-surface
status: shaping
horizon: now
supports:
  - ontahi.model.selection
  - ontahi.authority-policies
  - ontahi.react-graph-surface
relatedPlans:
  - ontahi://plans/128-ontahi-data-graph-execution-bridge
  - ontahi://plans/128a-ontahi-recursive-views-and-projectable-operation-results
  - ontahi://plans/128b-ontahi-projectable-operation-client-bridge
  - ontahi://plans/128f-remote-identity-scoped-entity-mutation-commands
  - ontahi://plans/138b-conditional-exact-entity-mutations
  - ontahi://plans/146-ontahi-runtime-protocol
  - ontahi://plans/147-application-bound-headless-graph-reads
  - ontahi://plans/142c-reflected-atomic-operation-execution
  - ontahi://plans/142h-distributed-execution-topologies
  - bookops://plans/55-runtime-agnostic-data-graph-and-pluggable-adapters
  - bookops://plans/57-client-runtime-bridge-and-server-dispatch
  - bookops://plans/68j-graph-execution-authority-api
migratedFrom: bookops://atlas/application-architecture-surface/data-graph-execution-routing
sourceCommit: 67713696
---

Data Graph Execution Routing lets one portable [[ontahi.model.selection|Selection]], Query, or
Command execute through the capability bound to its runtime. A runtime may lower the graph program
directly to safe browser storage, transport it to an authoritative server graph, or reject it when
no compatible authorized executor exists.

This makes direct Supabase access and bridged PostgreSQL access execution topologies of the same
language. The caller should not wrap an ordinary read or write in a
[[ontahi.model.domain-operation|Domain Operation]] merely because storage lives in another process.
Operations remain the primitive for named behavior, invariants, effects, contracts, and durable
intent.

The remote path is not an arbitrary data endpoint. A server graph boundary validates the canonical
program and enforces [[ontahi.authority-policies|Authority And Policies]] over Entities, fields,
operators, relation traversal, cardinality, row scope, and write limits. Direct browser storage must
provide equivalent enforcement at its authoritative data boundary, such as PostgreSQL RLS.

Runtime binding must preserve one call-site language, result model, cache identity, observability
surface, and provider-capability diagnostics across direct and remote execution.

Future distributed routing must name what any claim of “local” is relative to. Invocation
admission, Operation implementation availability, execution placement, and graph placement are
independent concerns: portable Operation code may execute in one identified runtime while its
Reads, Commands, and effects route to authorities owning different Entity populations. Current
`server-only` and `bridge` exposure remain the fail-closed implemented vocabulary; Plan 142h owns
research into richer placement rather than treating a third exposure value as sufficient.

Core's explicit Operation placement resolver looks up a target by semantic Operation identity in
trusted composition. A selected route identifies the target and its transport. Rejections distinguish
an unplaced Operation, an unavailable target binding, and an incompatible caller requirement.
The selected receiver still owns invocation admission and graph authority. The resolver performs
no dispatch or fallback.

The `topology(...)` composition surface mounts declared targets and applies the resolver to
Operation invocations. It owns lifecycle only for targets that supply teardown. An external
HTTP target stays host-owned, and an explicit default applies only to Operations without an
assignment. The Node worker adapter owns port creation and worker startup outside Core.

Distributed Ontahí communication includes more than Event propagation. Reads, Commands, and
Operation Invocations use request/result routes; Event subscriptions use delivery lifecycles. Both
may be local or cross-runtime and may share Runtime Protocol transports, correlation, capability
negotiation, and placement policy without becoming one semantic family. External ingress and
outbound webhook/broker subscriptions sit at a different adapter boundary because their peer does
not participate in the shared Ontahí semantic graph.

At a headless host boundary, the composed application owns that binding explicitly.
`application.graph.read(...)` interprets a plain Query or View as many rows and the semantic
`first`, `one`, `count`, and `exists` terminals as their corresponding result, while opening the
server runtime scope and pinning the storage configured by that exact application. Operation code
continues to use runtime-bound Effects so it inherits its existing authority, UnitOfWork, concerns,
and transaction rather than opening another application boundary.

Reflected Domain Operations also preserve static execution requirements. The current planner
combines `execution.atomicity: 'required'` with explicit live bindings and returns a local, bridge,
or unavailable affordance. React and Explorer consume that value to explain executability, but
invocation still travels through the same reflected Operation facade. A bridge affordance means a
route is configured; the authoritative server remains responsible for validating transaction
support and policy before evaluating the Operation.

The first proof exists in-process: a Selection authored from a runtime-bound Entity retains
that binding while its JSON form remains portable; read shaping and Command shortcuts execute
through the same bound runtime, and Operation inputs restore the binding on the authoritative
side.

The first remote path is implemented for reads. A versioned canonical Query program is rebuilt
against the server graph, checked by a default-deny semantic read policy, and executed through a
transport-neutral dispatcher. Express and Next.js adapt that same boundary, while React provides a
Fetch executor and semantic cache identity. Todo authors browser Queries through generated Entity
facades and sends them through the Express bridge without wrapper read Operations.

The React provider supplies a conventional lazy same-origin client but does not create authority.
Server routes and policy remain explicit, and the host derives the authoritative Principal from its
native request. Client `ExecutionIdentity` only partitions distributed cache state.

The first generic remote Entity write now transports the canonical `EntityMutationCommand` rather
than arbitrary provider or `GraphCommandSpec` programs. Create and exact-Ref update/delete are
rebuilt against server-owned Entities, checked by explicit per-action mutation and result Field
allowlists plus deliberately public `scope: 'all'`, and lowered by PostgreSQL. Missing targets are
structured cardinality rejections, while returned facts are projected before transport so newly
added stored Fields remain denied by default.

Authority-derived row scope is intentionally not simulated with a pre-read. It requires an atomic
intersection with the mutation target and remains follow-up work. Generated client Entities are
also not yet directly runtime-bound for fluent `.run()` outside the React executor, and telemetry,
reflected policy diagnostics, bulk writes, and upsert remain future routing work.

Exact Entity update/delete now also accept an equality condition over explicitly authorized stored
Fields. In-memory, PostgreSQL, Supabase, and the remote bridge must apply identity, condition, and
mutation as one atomic provider action. Conditional Commands cross a fail-closed versioned boundary
and collapse a zero-row result into one authority-safe rejection rather than pre-reading to explain
why it did not apply.

Recursive caller-authored Views and projectable Selection-shaped Operation results now work in Core
and through generated React clients. The caller supplies the materialization View, the Operation
supplies the semantic population, and both local and bridged invocation compose one final Query
plan. The generic remote Query bridge can therefore transport this settled result-shaping model
rather than inventing another projection language at the HTTP boundary.
