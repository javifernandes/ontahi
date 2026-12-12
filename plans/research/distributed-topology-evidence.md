# Distributed Execution Topologies — evidence and design history

Status: research

Companion to [142h](../backlog/142h-distributed-execution-topologies.md).

Source plan: [142. Declarative Model Semantics And Execution Planning](../done/142-declarative-model-semantics-and-execution-planning.md)

Shapes: [Data Graph Execution Routing](../../atlas/items/application-architecture-surface/data-graph-execution-routing.md),
[Runtime Protocol](../../atlas/items/application-architecture-surface/runtime-protocol.md),
[Runtime Capability Model](../../atlas/items/application-architecture-surface/runtime-capabilities.md),
[Authority And Policies](../../atlas/items/authority-and-policies.md),
[Semantic Program Kernel](../../atlas/items/model/semantic-program-kernel.md),
[Operation Invocation](../../atlas/items/model/operation-invocation.md),
[Event](../../atlas/items/model/event.md), and [Reaction](../../atlas/items/model/reaction.md).

## Summary

Investigate how one Ontahí semantic graph maps onto identified runtimes, execution authorities,
graph partitions, and deployment infrastructure without embedding one physical topology into the
domain program. Specify storage, execution, routing, replication, and convergence only after
concrete topology evidence exists.

This is deliberately WIP research. It records the semantic dimensions exposed by the current
`server-only` and `bridge` Operation vocabulary; it does not authorize replacing that vocabulary
before a second real topology proves the replacement.

Related plans:

1. [154. Semantic Program Kernel And Distributed Evaluation](../research/154-semantic-program-kernel-and-distributed-evaluation.md)
2. [146. Ontahí Runtime Protocol](../done/146-ontahi-runtime-protocol.md)
3. [159. Next.js Application Runtime Mount](../current/159-nextjs-application-runtime-mount.md)
4. [77. Domain Topology And Ontahí Explorer Layers](../next/77-domain-topology-and-graphos-layers.md)
5. [146l. Event Brokers, Egress, And Durable Processing](../backlog/146l-event-brokers-egress-and-processing.md)
6. [160. Semantic Modules, Composition, And System Boundaries](../research/160-semantic-modules-composition-and-system-boundaries.md)
7. [179. Browser-local Operation Runtime](../current/179-browser-local-operation-runtime.md)
8. [142i. MessagePort And SharedWorker Browser Runtime](../current/142i-messageport-and-sharedworker-browser-runtime.md)
9. [142j. Node Worker Operation Placement](../backlog/142j-node-worker-operation-placement.md)
10. [142k. Browser-local Durable Operation Recovery](../backlog/142k-browser-local-durable-operation-recovery.md)
11. [180. Semantic Runtime Infrastructure And Control Plane](../research/180-semantic-runtime-infrastructure-and-control-plane.md)

## Current evidence and revised sequence

PR #430 changes the starting point of this research. Ontahí now has a private
`@ontahi/runtime-browser` workspace package, the Gratitude Journal, IndexedDB persistence, an
in-process Runtime Protocol transport, and Devtools Activity and Console over the same browser
Data Graph. PR #432 adds SQLite relational-read evidence but does not change the browser topology.

The implemented browser application already composes:

1. portable Entity and immediate Domain Operation declarations;
2. a browser Operation host and shared UnitOfWork implementation;
3. a transport-neutral Runtime Protocol dispatcher;
4. a `RuntimeTransport` whose in-process `request` delegates directly to that dispatcher;
5. a diagnostic transport router consumed by the UI and Devtools;
6. replaceable in-memory, localStorage, and IndexedDB persistence.

The missing first seam is therefore not a new protocol family or deployment DSL. The current
`createBrowserApplication(...)` owns both runtime construction and the in-process client binding.
The next experiment should expose the receiver/host independently and add a portable MessagePort
request adapter around the existing envelope and dispatcher.

The dependency-driven sequence is:

```mermaid
flowchart LR
    A["Browser tab\nin-process"] --> B["MessagePort\ntransport"]
    B --> C["SharedWorker\none shared runtime"]
    C --> D["Node worker_threads\nmultiple runtimes"]
    D --> E["Operation placement\ninside one application"]
    E --> F["Independent process\nconfigurable transport"]
    F --> G["Runtime discovery\nand reflection"]
    G --> H["Simulation"]
    H --> I["Mutable local\ncontrol plane"]
```

Each arrow adds one dominant variable. Browser in-process versus SharedWorker changes the host and
transport while retaining one runtime, graph, storage binding, domain, and client contract. The
Node worker experiment then changes runtime multiplicity and execution placement without also
introducing a network or storage partition. Independent processes come only after worker_threads
prove placement with the same portable MessagePort-shaped boundary.

Browser durability remains a parallel follow-up. IndexedDB currently persists Entity rows, not a
restartable Operation run and checkpoint. Recovery after all tabs close is valuable but is not a
prerequisite for proving Node execution placement.

## Two hypotheses that must remain distinct

```mermaid
flowchart TB
    subgraph Shared["SharedWorker: multiple clients, one runtime"]
      T1["Tab A"] <-->|MessagePort| BR["Browser Runtime"]
      T2["Tab B"] <-->|MessagePort| BR
      DT["Devtools"] <-->|MessagePort| BR
      BR --> IDB[("IndexedDB")]
    end

    subgraph Distributed["Node workers: multiple runtimes, one semantic application"]
      WEB["Node Web Runtime"] <-->|MessagePort| CPU["Node Worker Runtime"]
      WEB --> DB[("Shared storage")]
      CPU --> DB
    end
```

The SharedWorker experiment proves client independence, shared graph ownership, and runtime
lifecycle visibility. It does **not** prove distributed Operation placement: all Operations still
execute inside one Browser Runtime. The Node experiment must prove a semantic invocation crossing
between identified runtimes and must contain a negative assertion that prevents silent local
fallback.

## Experimental controls

| Phase                | Clients | Runtime instances | Execution placement | Transport                          | Storage question            |
| -------------------- | ------: | ----------------: | ------------------- | ---------------------------------- | --------------------------- |
| Browser in-process   |       1 |                 1 | local               | direct adapter                     | existing IndexedDB          |
| Browser SharedWorker |      2+ |                 1 | local to worker     | MessagePort                        | same IndexedDB owner        |
| Node worker_threads  |      1+ |                 2 | selected Operation  | MessagePort                        | one shared existing adapter |
| Node processes       |      1+ |                2+ | selected Operation  | HTTP or another configured adapter | unchanged first             |

The same topology parity scenario should retain semantic Entity and Operation identities, domain
declarations, portable implementation source, supported outcomes, Ref materialization, and
authority checks. Evidence must also identify the actual runtime instance, correlate both sides of
the boundary, and reject an incompatible or unavailable placement without local fallback.

## Working thesis

`local` is not a complete semantic location. It is always local **to an identified runtime
instance, graph segment, authority placement, or current evaluator**. Browser, Next.js, Express,
workflow, worker, and cluster are implementation categories; none is a stable semantic coordinate
by itself.

The current `exposure: 'server-only' | 'bridge'` vocabulary compresses at least four independent
questions:

1. **Invocation admission:** which runtimes or trust boundaries may request an Operation?
2. **Implementation availability:** which runtime kinds carry an implementation capable of
   evaluating it?
3. **Execution placement:** must evaluation happen at one authority, may it happen at the caller,
   or may a scheduler choose among eligible runtimes?
4. **Graph placement:** which runtime or partition owns the Entities and Relations touched by the
   resulting Reads, Commands, invariants, and effects?

These axes must not be collapsed into a future three-value exposure enum. A remotely invocable
Operation may execute at one authoritative runtime, while a portable Operation may execute in the
current evaluator and still route individual graph effects to several Entity authorities.

## Integration map: boundary × direction

Earlier integration designs can mix transport, semantic primitive, authority, and deployment into
one idea of “remote”. Two independent dimensions make the space clearer: whether the peer is an
external system or another participant in the same Ontahí semantic graph, and whether information
is entering or leaving the runtime or segment under consideration.

| Boundary                     | Into this runtime or graph segment                                                                                                           | Out of this runtime or graph segment                                                                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **External system**          | An ingress adapter authenticates and normalizes an external delivery into a canonical Event occurrence or Operation Invocation.              | A managed egress subscription projects a canonical Event occurrence into an HTTP, queue, broker, or provider delivery.                                            |
| **Federated Ontahí runtime** | Runtime Protocol receives a semantic Read, Command, Operation Invocation, or remote Event delivery and re-enters local policy and authority. | An Evaluation Route dispatches Reads, Commands, or Operations synchronously, or routes Event deliveries asynchronously, to another identified runtime or segment. |

Direction is relative to one runtime or graph segment; it is not an intrinsic property of the
semantic program. “External” means the peer does not participate in the shared Ontahí model and
therefore needs a technology/provider adapter. “Federated” means both sides share canonical
semantic identities and protocol families even when their implementations, languages, storage,
and deployment technologies differ.

Events are therefore not the universal communication mechanism of a distributed Ontahí graph.
Reads, Commands, and Operation Invocations provide request/result communication; Event
subscriptions and deliveries provide asynchronous fact propagation. Both require routing,
capability negotiation, authority, correlation, and observability, but preserve their different
semantics. Plan 146l owns reusable outbound delivery to external systems; this plan owns placement
and communication among Ontahí graph segments.

Plan 160 owns semantic Module identity, cross-Module Relations, direct Operation use, Event
subscriptions, and attributed extensions before distribution. A Module may influence placement,
but it is not a `GraphSegment` or deployment unit. This plan may distribute a proven composition;
it must not invent Module boundaries from infrastructure topology.

## Provisional topology elements

These names describe research concepts, not accepted TypeScript APIs.

| Element              | Provisional meaning                                                                            |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| `RuntimeIdentity`    | Stable identity of an evaluator or deployment participant, not merely its framework kind       |
| `RuntimeKind`        | Browser, web server, worker, workflow, model-backed executor, or another implementation class  |
| `CapabilitySet`      | Semantic program forms, implementations, guarantees, and resources a runtime can provide       |
| `GraphSegment`       | A set of Entity/Relation populations governed by one explicit routing and consistency boundary |
| `PlacementPolicy`    | Trusted application rule mapping graph population or execution work to eligible runtimes       |
| `PartitionKey`       | Domain-derived routing identity such as tenant, workspace, region, or Entity locator component |
| `ExecutionAuthority` | Runtime placement allowed to commit a particular effect or preserve a required invariant       |
| `EvaluationRoute`    | Inspectable decision to execute here, dispatch elsewhere, split evaluation, or reject          |

Runtime identity, authenticated Principal, tenant identity, graph identity, and cache
`ExecutionIdentity` remain distinct. A client claim cannot select a privileged placement or move an
effect to another authority.

## Candidate semantic cases

1. **Authority-bound Operation:** invocable only inside its admitted execution authority. This is
   the durable meaning currently approximated by `server-only`; it must not mean “any server”.
2. **Remotely invocable authority Operation:** visible to other runtimes through Runtime Protocol,
   but executed by the runtime or replica set owning the required authority. This is the current
   `bridge` case.
3. **Portable Operation implementation:** an eligible runtime evaluates the Operation code where it
   is already running. Its graph Reads and Commands may still route independently to the authority
   of each affected Entity population.
4. **Scheduled eligible execution:** several runtimes can preserve the contract, and trusted
   placement policy selects one according to load, locality, cost, tenant tier, or availability.

The same application may therefore place one Entity subgraph in a shared cluster, another in a
specialized service, and selected tenant partitions in dedicated capacity. That is a topology of
the semantic graph, not a requirement to split domain meaning into service-specific APIs.

## Example research scenario

Atlas-like workspaces provide a useful future proof without becoming scope for this plan:

```text
Workspace partition key
  shared tier  -> shared graph segment / shared executor pool
  premium tier -> dedicated graph segment / dedicated executor pool

Portable Operation starts in an eligible runtime
  -> reads Source metadata from the workspace's authority
  -> invokes reconciliation at the placement that owns that partition
  -> emits progress through a separately capable durable runtime
```

The semantic identities of Workspace, Source, reconciliation, and progress remain stable while
placement changes. A pricing tier may influence trusted placement policy; it must not become domain
authorization or caller-selected authority.

## Scope

1. Model storage and execution topology independently from authored domain semantics.
2. Distinguish authority-serialized guarantees from separately proven merge-safe guarantees.
3. Record offline queueing, replication, conflict, retry, and reconciliation assumptions.
4. Define inspectable availability when a runtime cannot satisfy the required guarantees.
5. Separate Operation invocation admission, implementation availability, execution placement, and
   graph placement.
6. Model partitioning by Entity population or domain identity, including tenant-specific placement,
   without turning deployment coordinates into portable caller authority.
7. Let reflection and observability explain the selected route and its required guarantees.
8. Prove both synchronous semantic RPC and asynchronous Event delivery across identified runtimes
   without collapsing them into one transport or lifecycle.

## Non-Goals

1. Do not promise generic distributed transactions.
2. Do not equate eventual consistency, CRDT use, or retry with invariant preservation.
3. Do not publish a capability vocabulary without a concrete second topology.
4. Do not rename `server-only` or `bridge`, add a third exposure value, or promise code mobility in
   this research phase.
5. Do not treat Kubernetes, regions, pods, framework names, or pricing tiers as intrinsic domain
   semantics.
6. Do not infer distributed transactions across graph segments.
7. Do not treat external webhook or broker subscription management as graph federation; Plan 146l
   owns that adapter-facing boundary.

## Research slices

1. **MessagePort and SharedWorker:** extract the browser receiver from its in-process binding, add a
   browser/Node-shaped MessagePort adapter, and prove two tabs plus Devtools share one Gratitude
   Journal runtime, graph, persistence binding, and diagnostic stream.
2. **Node worker runtime:** reuse the adapter with `worker_threads`, introduce explicit runtime
   identity evidence, and execute one meaningful portable Operation in a real worker with no local
   fallback.
3. **Operation placement:** select local or worker execution through application composition while
   preserving domain declarations and implementation source; specify nested invocation, authority,
   Ref reconstruction, UnitOfWork, failure, cancellation, and correlation boundaries.
4. **Independent process:** replace the thread boundary with a separately started process and one
   existing or minimal network transport without changing placement semantics or storage.
5. **Graph placement:** prove one application composed from two explicitly identified graph
   segments, then add a portable Operation whose evaluation and graph-effect placement differ.
6. **Population placement:** route one domain-derived partition, such as two tenants, to different
   placements while retaining common semantic identities.
7. **Reflection:** expose the selected route, runtime identity, rejected guarantees, and causal
   evidence through one read-only contract independent of Devtools and CLI.
8. **Remote Events:** add one remote Event subscription only after request/result placement is
   proven, preserving the different lifecycle semantics.
9. Only then propose mutable topology, reconciliation, or infrastructure materialization.

## Open questions

1. Is a graph segment declared over Entity types, Entity populations, Relations, locator ranges, or
   a composition of these?
2. Which semantic guarantees travel with an Operation implementation, and which belong to each
   effect it requests?
3. How is portable implementation code identified, versioned, verified, and admitted without
   shipping secrets or privileged dependencies to an untrusted runtime?
4. When can evaluation split safely, and when must a complete Unit of Work remain inside one
   authority-serialized placement?
5. How do Refs retain stable identity while resolution crosses partitions or moves between them?
6. Which consistency and failure semantics are visible in the semantic program versus supplied by
   environment bindings?
7. Can tenant-specific placement remain entirely application configuration, or must reflected
   topology expose a semantic partition identity for diagnostics and policy?
8. What is the equivalent of capability negotiation between independently versioned runtimes?
9. Which routing envelope is genuinely shared by synchronous invocation and asynchronous Event
   delivery, and which lifecycle fields must remain family-specific?

## Acceptance Checklist

- [x] Browser-local and Node hosts execute the same Gratitude Journal declarations and portable
      immediate Operation implementations (PR #430).
- [x] The browser host exposes Runtime Protocol and Devtools over an instrumentable in-process
      `RuntimeTransport` (PR #430).
- [ ] Switching the Gratitude Journal between in-process and SharedWorker deployment requires only
      host composition; domain declarations and UI-facing semantic clients stay unchanged.
- [ ] Two independent tabs share one Browser Runtime, graph, IndexedDB binding, and observable
      execution, and one tab can continue after the other disconnects.
- [ ] The same MessagePort adapter works against a real Node `worker_threads` boundary.
- [ ] One selected Operation executes in the worker with explicit runtime identity and a negative
      assertion proving no local fallback occurred.
- [ ] One concrete distributed topology supplies the motivating evidence.
- [ ] Required guarantees are semantic and testable rather than provider labels.
- [ ] Authority-serialized and merge-safe execution remain distinct.
- [ ] Unsupported execution is explicit and fail-closed.
- [ ] Every use of “local” names the runtime, evaluator, segment, or authority it is relative to.
- [ ] Invocation admission and execution placement can vary independently.
- [ ] One portable Operation executes outside the authority that owns at least one of its graph
      effects without weakening that effect's policy or consistency boundary.
- [ ] One domain-derived partition routes different Entity populations to different placements
      while retaining common semantic identities.
- [ ] Reflection can explain why an Operation executes here, dispatches elsewhere, or is unavailable.
- [ ] Cross-runtime Reads, Commands, Operations, and Event deliveries preserve one semantic
      identity space without pretending their execution and delivery lifecycles are equivalent.

## Decisions

1. Begin with browser SharedWorker because PR #430 supplies a complete semantic fixture and an
   existing in-process control topology. This reduces simultaneous variables before Node placement.
2. Reuse Runtime Protocol envelopes, dispatcher, `RuntimeTransport`, router, diagnostics, and
   family-specific observation. Do not create a second worker RPC protocol.
3. Keep environment bindings platform-specific at the edge: browser `MessagePort` and Node
   `worker_threads.MessagePort` need not share TypeScript globals, but they must implement one
   portable adapter contract and conformance suite.
4. Keep SharedWorker and distributed placement as separate proofs: client multiplicity is not
   runtime multiplicity.
5. Do not block Node workers on browser checkpoint recovery.
6. Establish read-only reflection before Devtools/CLI projections and simulation before mutation.

## Closure / Evolution

This umbrella remains backlog research. Plan 142i is the smallest executable next slice. Plan 142j
depends on its transport seam and owns the first genuine multi-runtime proof. Plan 142k is an
independent durability branch. Plan 180 owns the long-horizon infrastructure and control-plane
questions so they cannot inflate the first two experiments.
