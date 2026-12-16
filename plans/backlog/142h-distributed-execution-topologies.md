# 142. Distributed Execution Topologies

Status: backlog
Advances: ontahi.goal.execution-independence

Canonical ID: `ontahi://plans/142h-distributed-execution-topologies`

Source plan: [Declarative Model Semantics And Execution Planning](../done/142-declarative-model-semantics-and-execution-planning.md)

Can one Ontahí application change where its Operations execute while preserving its domain
declarations, portable implementations, and supported guarantees? Start from the browser-local
Gratitude Journal in PR #430. Each child closes on an independently useful result.

This research advances [Execution Independence](../../atlas/items/goals/execution-independence.md)
by testing which guarantees an Operation preserves across eligible placements.

## Architecture evolution

```mermaid
flowchart TD
    A["Browser tab · UI and runtime"] --> B["SharedWorker · one browser runtime for several tabs"]
    B -->|"Reuse MessagePort with Node bindings"| C["Node control · one runtime owns both Operations"]
    C -->|"Move one Operation over MessagePort"| D["Node main runtime + worker runtime"]
    D -->|"Swap thread for process and transport for HTTP"| E["Node main runtime + independent receiver"]
    D --> F["Declarative topology · common composition for the three controls"]
    E --> F
    F -.-> G["WASM research · resource, implementation, target"]
```

The browser pair keeps the Journal model and IndexedDB binding. The Node comparison has its own
in-process control and keeps one storage configuration as the selected Operation moves between
runtimes. IndexedDB recovery branches off the browser work. The infrastructure research uses
evidence from the browser, Node thread, and Node process experiments.

## Research tree

- **142.1** [MessagePort and SharedWorker](../done/142i-messageport-and-sharedworker-browser-runtime.md) — share one Browser Runtime across tabs.
  - **142.1.1** [Browser host and MessagePort](../done/142i-messageport-and-sharedworker-browser-runtime.md#14211-browser-host-and-messageport)
  - **142.1.2** [SharedWorker and multi-tab proof](../done/142i-messageport-and-sharedworker-browser-runtime.md#14212-sharedworker-and-multi-tab-proof)
- **142.2** [Node Worker Operation Placement](../done/142j-node-worker-operation-placement.md) — move one Operation to another runtime.
  - **142.2.1** [Declarative topology composition](../done/142j-node-worker-operation-placement.md#14221-declarative-topology-composition) — consolidate the direct, worker, and HTTP proofs behind one application API.
- **142.3** [Independent Node Process](../done/142l-independent-node-process-placement.md) — repeat placement over a network transport.
- **142.4** [Browser-local Durable Operation Recovery](../done/142k-browser-local-durable-operation-recovery.md) — resume from IndexedDB after reopening.
  - **142.4.1** [Reusable browser executor and Task Storage](../done/142k-browser-local-durable-operation-recovery.md#14241-reusable-browser-executor-and-task-storage)
  - **142.4.2** [Durable waits and recovery](../done/142k-browser-local-durable-operation-recovery.md#14242-durable-waits-and-recovery)
  - **142.4.3** [Effects and capability evidence](../done/142k-browser-local-durable-operation-recovery.md#14243-effects-and-capability-evidence)
- **142.5** [Semantic Runtime Infrastructure and Control Plane](../research/180-semantic-runtime-infrastructure-and-control-plane.md) — work from reflection through simulation toward authorized topology changes.

- **142.6** [WebAssembly, WASI, and Portable Execution](../research/142m-webassembly-portable-execution-targets.md) — test which guarantees survive a change of execution engine.
  - **142.6.1** [Resource binding](../research/142m-webassembly-portable-execution-targets.md#14261-resource-binding)
  - **142.6.2** [Implementation binding](../research/142m-webassembly-portable-execution-targets.md#14262-implementation-binding)
  - **142.6.3** [Topology target](../research/142m-webassembly-portable-execution-targets.md#14263-topology-target)

- **142.7** [Graph Storage Topology and Partitioning](../research/142n-graph-storage-topology-and-partitioning.md)
  - **142.7.1** [Reflect configured storage bindings](../research/142n-graph-storage-topology-and-partitioning.md#14271-reflect-configured-storage-bindings)
  - **142.7.2** [Place Entities across storage bindings](../research/142n-graph-storage-topology-and-partitioning.md#14272-place-entities-across-storage-bindings)
  - **142.7.3** [Verify framework Entities use the same placement model](../research/142n-graph-storage-topology-and-partitioning.md#14273-verify-framework-entities-use-the-same-placement-model)

    142.2 reuses the adapter from 142.1.1. The browser proof comes first in the roadmap, and 142.3
    builds on 142.2. Recovery can proceed independently of the Node experiments. The infrastructure
    research checkpoint uses evidence from both browser and Node topologies.

Numbers show the hierarchy in this roadmap. Canonical IDs stay stable. The
[evidence and design history](../research/distributed-topology-evidence.md) preserves earlier
decisions, diagrams, and later graph placement, partitioning, and Event delivery questions.
