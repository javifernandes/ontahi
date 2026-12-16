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
