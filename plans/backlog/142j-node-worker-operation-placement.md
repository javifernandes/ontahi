# 142j. Node Worker Operation Placement

Status: backlog

Canonical ID: `ontahi://plans/142j-node-worker-operation-placement`

Parent plan: [142h. Distributed Execution Topologies](142h-distributed-execution-topologies.md)

Depends on: [142i. MessagePort And SharedWorker Browser Runtime](../current/142i-messageport-and-sharedworker-browser-runtime.md)

Shapes: [Execution Topology](../../atlas/items/application-architecture-surface/execution-topology.md),
[Data Graph Execution Routing](../../atlas/items/application-architecture-surface/data-graph-execution-routing.md),
and [Operation Implementation Binding](../../atlas/items/model/operation-implementation-binding.md).

Roadmap position: **142.2**

## Objective and closure criterion

**Objective.** Move one portable Domain Operation to an identified Node worker by changing application composition.

**Closure.** The same scenario passes in both Node topologies. Worker-side evidence proves execution in a real thread, and terminating it produces an explicit failure without local fallback.

## Summary

Reuse the MessagePort transport with Node `worker_threads` and prove that one semantic application
can place a selected Domain Operation in another runtime instance without changing the domain
declaration or portable implementation source. Start with one main runtime, one worker, one
Operation, and shared existing storage.

## Proposed Form

```mermaid
flowchart LR
    C["Client"] --> M["Node main runtime"]
    M <-->|"Runtime Protocol / MessagePort"| W["Node worker runtime"]
    M --> DB[("Shared storage")]
    W --> DB
```

The first fixture may reuse the Gratitude Journal only if it provides meaningful cross-runtime
behavior. Otherwise use the smallest existing application whose selected Operation is
computationally or capability-distinct and can share one truthful storage adapter. Do not introduce
Classroom merely to make the example look distributed.

## Scope

1. Bind the browser-proven MessagePort adapter to Node worker threads.
2. Give main and worker runtimes explicit identities and observable execution evidence.
3. Place one Operation implementation in the worker through application composition.
4. Reconstruct portable input, Refs, trusted context, and locally bound resources at the receiver.
5. Define nested invocation, UnitOfWork, authority, cancellation, timeout, worker crash, and lost
   response behavior for the supported slice.
6. Run one topology parity harness against monolith and worker configurations.
7. Fail closed when placement or required guarantees are unavailable.

## Non-Goals

1. No independent process or network transport.
2. No worker pool, autoscaling, actor placement, or population partitioning.
3. No generic distributed transaction or transparent JavaScript closure transfer.
4. No storage replication or migration of in-flight work.
5. No general service discovery or mutable control plane.

## Verification

- [ ] Monolith and worker configurations run the same behavioral scenario and domain source.
- [ ] The selected Operation executes on a distinct real worker thread.
- [ ] A negative test fails if local fallback executes the selected Operation.
- [ ] Runtime identities and cross-boundary correlation are observable.
- [ ] Portable Refs and inputs reconstruct through the receiving model rather than transferring
      graph objects, database handles, Effect closures, or mutable JavaScript references.
- [ ] Unsupported UnitOfWork or authority guarantees reject before effects execute.
- [ ] Worker startup, crash, timeout, cancellation, and teardown have explicit tested outcomes.
- [ ] Changing topology requires only composition and placement configuration.

## Open Questions

Candidate placement experiment: **find related gratitudes**. Start with a small pretrained
embedding model running locally. Compare retrieval relevance against keyword search using a
fixed corpus and return Refs to real Journal entries. Measure model loading, indexing, query
latency, and caller responsiveness with in-process inference and worker-owned inference. Keep
the semantic Operation, corpus, and model constant across both placements. Investigate runtime
and backend portability before choosing the worker fixture.

WollokIA could use the same retrieval capability to surface conceptually related exercises or
examples from its own corpus. Evaluate relevance separately for each application. Consider
training or adapting a model only if measured failures justify it.

1. Is Operation implementation binding the first placement key, or should composition select by
   Operation identity while bindings remain independently selectable?
2. Must the complete UnitOfWork move to the worker for the first proof?
3. Which existing shared storage adapter provides the lowest-setup truthful evidence?
4. How does nested semantic invocation avoid recursive routing loops?
