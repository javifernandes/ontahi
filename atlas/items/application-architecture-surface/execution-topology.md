---
id: ontahi.execution-topology
kind: concept
title: Execution Topology
parent: ontahi.application-architecture-surface
status: shaping
horizon: later
supports:
  - ontahi.model.application
  - ontahi.data-graph-execution-routing
  - ontahi.runtime-protocol
  - ontahi.runtime-capability-model
relatedPlans:
  - ontahi://plans/142h-distributed-execution-topologies
  - ontahi://plans/142m-webassembly-portable-execution-targets
  - ontahi://plans/142i-messageport-and-sharedworker-browser-runtime
  - ontahi://plans/142j-node-worker-operation-placement
  - ontahi://plans/180-semantic-runtime-infrastructure-and-control-plane
---

Execution Topology describes how one Ontahí Application is composed onto identified runtime
instances, hosts, transports, graph/storage placements, authority boundaries, and Operation
placements without changing the Application's semantic identities.

It keeps several axes distinct:

1. a Runtime Kind describes an implementation class such as browser or Node;
2. a Runtime Instance is one live evaluator with its own lifecycle and identity;
3. a Host is the browser tab, SharedWorker, thread, process, or another environment containing it;
4. Execution Placement selects where an Operation implementation evaluates;
5. Graph Placement selects where Entity and Relation populations are read and changed;
6. Transport projects Runtime Protocol between participants;
7. Authority and required guarantees constrain which placements are eligible;
8. storage and Resource bindings remain independently composed capabilities.

Multiple clients sharing one runtime are not a distributed Application. A SharedWorker may serve
several tabs while retaining one runtime, graph, and execution placement. Distributed execution
begins when a semantic invocation can cross between identified runtime instances while retaining
its Operation identity, portable contract, authority checks, correlation, and explicit failure
semantics.

Authored Semantic Modules are not deployment units. Module ownership may inform trusted placement,
but composition survives when several Modules share one runtime or one Module's Operations are
placed across runtimes.

The first reflected topology should be read-only and evidence-backed. Declared, resolved,
discovered, and observed topology can differ: a declared runtime may be unavailable, a discovered
runtime may be incompatible, and observed state may already be stale. Devtools, Explorer, CLI, and
agents should consume a shared authority-filtered reflection contract rather than each deriving
topology from transport-local diagnostics.

Mutable topology, infrastructure materialization, and reconciliation remain future research. They
require simulation, administrative authority, approvals, auditability, idempotency, failure
recovery, and resource limits beyond ordinary runtime inspection.
