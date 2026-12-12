# Execution Topology

A runtime supplies the capabilities that interpret an Ontahí model. An execution topology
describes where its participants run, how they communicate, and where their state lives.

## Two tabs, one runtime

The [Gratitude Journal](../../../examples/gratitude-journal/README.md#sqlite-in-opfs) and
a typical server deployment both have multiple clients talking to one execution owner.

```mermaid
flowchart LR
  subgraph Local["Browser only · one origin and profile"]
    direction TB
    A["Tab A"] & B["Tab B"] -->|MessagePort| S["SharedWorker · ingress"]
    S -->|MessagePort| T["SQLite relay · elected tab"]
    T -->|MessagePort| W["DedicatedWorker · Ontahí runtime"]
    W --> E["SQLite WASM · same worker"]
    E --> F[("OPFS")]
  end
  subgraph Remote["Client–server · example deployment"]
    direction TB
    C["Client A"] & D["Client B"] -->|HTTP| H["Server · ingress and Ontahí runtime"]
    H -->|SQL connection| P[("Database server")]
  end
```

The SharedWorker accepts both tabs' ports. A Web Lock elects one tab to start the
DedicatedWorker and relay requests to it. Domain Operations run in that worker, where SQLite
WASM owns the OPFS connection. After a journal Operation completes, the SharedWorker broadcasts
a revision. Both tabs read the updated graph through Runtime Protocol.

In this Chromium configuration, the DedicatedWorker belongs to a tab. Closing the elected tab
releases the lock. A remaining tab then starts a new DedicatedWorker and reopens the same SQLite
file, through the same SharedWorker ingress. Committed writes survive the handoff and also survive
restarting the browser in the same profile and origin. The proof covers completed writes and
new requests after takeover. Recovery of interrupted Operations is a separate guarantee.

See the [capability matrix](05-adapter-capability-matrix.md#browser-data-graph)
for the guarantees exercised by this deployment.
