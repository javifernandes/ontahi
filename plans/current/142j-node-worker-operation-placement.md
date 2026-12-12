# 142j. Node Worker Operation Placement

Status: current

Canonical ID: `ontahi://plans/142j-node-worker-operation-placement`

Parent plan: [142h. Distributed Execution Topologies](../backlog/142h-distributed-execution-topologies.md)

Depends on: [142i. MessagePort And SharedWorker Browser Runtime](142i-messageport-and-sharedworker-browser-runtime.md)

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

### First checkpoint

Run the same read-only `Submission.evaluate` fixture through the Node Operation runner in the
main thread and in a real Node worker. Transfer one end of a `MessageChannel` to the worker and
reuse the browser-proven transport, canonical envelope, and receiver dispatcher.

Run `pnpm --filter @ontahi/runtime-browser... -r --if-present build` followed by
`pnpm --filter @ontahi/runtime-browser test:node-message-port`. Thread identity is test evidence
from the host. The current fixture extends the first read-only proof with real graph effects.

Checkpoint evidence: the real worker accepted the existing adapter directly through the Node
port's EventTarget interface. Both answer cases matched the in-process control. Terminating the
worker after it received a request rejected that request and subsequent calls with
`MessagePort disconnected`. Keep the adapter in its existing private package while the next
experiment tests whether placement introduces any additional transport requirements.

### Placement with graph effects

The fixture now composes `Submission.evaluate` onto either the main runtime or the worker.
Both configurations seed an identical file-backed SQLite graph. Within the worker configuration,
the worker opens its own connection to that scenario's database and the main runtime reads the
committed grade through a separate connection. The semantic input carries an existing Submission
Ref. Its answer is resolved at the receiver, and the Operation writes the grade using a graph
Command. The placement map belongs to the caller composition and a worker failure has no
in-process fallback.

The proof compares success, missing-Ref failure, and committed rows across both configurations.
It terminates a worker before the Operation runs and checks that the grade stays unmodified.
SQLite is the control adapter for these Node tests. Receiver authority and cross-runtime
UnitOfWork semantics remain open.

### Remaining placement work

Nested invocation checkpoint: `Submission.submit` calls an injected semantic evaluation binding
with a Submission Ref. The composition lowers the call to the existing Operation family and
chooses an in-process receiver or a worker port. In both cases the same submit and evaluate
implementations produce the same committed grade. The fixture records the parent exchange ID,
child exchange ID, configured destination, transport, and observed thread identity. The child
receiver reports its own exchange ID, which joins the two sides of that trace.

The worker admits evaluation using fixture-owned configuration. Denial and a caller composition
that requires a shared Unit of Work both return an explicit failure and leave the grade unchanged.
The allowed remote evaluation owns a separate invocation and graph write. This fixture uses a
test-only authority rule, correlation recorder, and composition binding. It leaves the general
policy and context-propagation contracts open.

Compare the fixture's composition map with the existing Runtime Transport router. The current
router selects a transport by protocol family or observation capability. This fixture selects
an execution receiver by semantic Operation identity within one family. Explore a composite
invocation route that resolves trusted placement first and delegates to an existing transport.
Keep receiver admission and graph authority at the target. Promote a Core API after another
fixture demonstrates the same route contract and failure semantics.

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
