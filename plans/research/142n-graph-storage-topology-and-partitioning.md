# 142.7. Graph Storage Topology and Partitioning

Status: research
Advances: ontahi.goal.execution-independence

Canonical ID: `ontahi://plans/142n-graph-storage-topology-and-partitioning`

Parent: [Distributed Execution Topologies](../backlog/142h-distributed-execution-topologies.md)

## Objective

Make persistence bindings inspectable alongside runtimes, then determine how one Ontahí
graph can place Entities across storage bindings while preserving its semantic contracts.
This advances [Execution Independence](../../atlas/items/goals/execution-independence.md)
and tests the [graph distribution vision](../../docs/vision.md#graph-distribution).

```mermaid
flowchart LR
    A["Browser tab"] --> B["Browser Runtime"] --> C["IndexedDB"]
    D["Browser tab"] --> F["SharedWorker"] --> G["IndexedDB"]
    E["Browser tab"] --> F
    H["Browser tab"] --> I["Backend runtime"] --> J["Configured storage"]
```

## 142.7.1 Reflect configured storage bindings

**Objective.** Show an authorized view of the persistence bindings a host actually
configured. Use the Journal in-process and SharedWorker modes, and TodoList with its
configured backend storage. Inspection exposes logical binding identity and adapter
kind. Paths, credentials, and connection strings stay within the host.

**Closure.** Devtools draws the three topologies from host-reported bindings.
Multiple connections to one host resolve to the same storage node when that host
reports one shared binding. A change of adapter appears in the diagram through
composition. A denied topology read exposes no binding details.

**Evidence.** Chromium shows the Journal graph's IndexedDB binding with a local runtime
and with two tabs sharing one SharedWorker. TodoList uses the same client build with an
in-memory backend and with a real PostgreSQL backend. The diagram and selected-target
details show the adapter reported by each backend. The protocol test checks denial,
projection of public fields and removal of bindings to hidden instances.

### Architecture vocabulary

A runtime instance is an execution participant. A browser tab can be a client and can also
host a runtime. A Node process or worker thread is a host for a runtime instance. A configured
target groups the runtime instances eligible for a placement.

A storage is a data participant with its own logical identity and adapter kind. A storage
binding connects a runtime instance to a storage for a declared role. This checkpoint
reports the graph role. A transport describes how an execution connection carries messages.
Placement relates work to a target. It can evolve independently of the execution connections
and storage bindings. Entity coverage, authority and guarantees are separately inspectable
as the model grows.

## 142.7.2 Place Entities across storage bindings

**Objective.** Declare which Entities a storage binding owns and evaluate a small
two-binding composition. Trace both directions with the same model, from an Entity
to its binding and from a binding to its Entities. Exercise a Relation, a Selection,
and an Operation that cross the boundary.

**Closure.** Move a group of Entities by changing composition and verify identity,
Refs and query results in the supported cases. Document the behavior for cross-binding
reads, writes, partial failure, and transaction requirements. Demonstrate an explicit
rejection when the composition cannot provide a required guarantee.

## 142.7.3 Verify framework Entities use the same placement model

**Objective.** Coordinate with [177b Shared Storage and UnitOfWork](../backlog/177b-shared-storage-unit-of-work.md).
Use the same Entity placement rules for Task records once the shared persistence contract
can provide the required semantics. The application can keep Task Entities with domain
Entities or give them a dedicated binding through composition.

**Closure.** Use the same Task recovery proof with both bindings. Verify guarded claims,
lease fencing, checkpoints, retention and recovery. Record which atomic transitions the
shared API must support and which guarantees require co-location or an explicit coordination
mechanism. Treat today's dedicated `TaskStorage` adapter as migration evidence for 177b.
The storage reflection proof in 142.7.1 can proceed while this work is deferred.
