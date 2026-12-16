# 177b. Shared Storage and UnitOfWork

Status: backlog

Canonical ID: `ontahi://plans/177b-shared-storage-unit-of-work`

## Question

Can application Entities and framework records such as Task runs, Event occurrences, and
deliveries use one Storage API and participate in the same explicit UnitOfWork? The SQLite
composition proof in [plan 177](../current/177-sqlite-data-graph-and-local-runtime.md) shares
one file across adapters with independent transactions. The design question applies across
Ontahí persistence providers.

## First proof when resumed

- Model the relevant framework records as Entities. Preserve private checkpoints, guarded
  claims, lease fencing, and the required indexes.
- Commit an application graph write and retained Event acceptance in one UnitOfWork.
  A forced rollback must leave neither record, and delivery may begin only after commit.
- Document the capabilities required of a storage provider and the recovery boundary for
  Task execution and external effects.

Resume the [browser SQLite pilot](../current/177a-sqlite-browser-data-graph.md) before this work.

[Graph Storage Topology and Partitioning](../research/142n-graph-storage-topology-and-partitioning.md)
will use the shared contract to test whether composition can place Task Entities alongside
domain Entities or give them a dedicated storage binding while preserving recovery semantics.
