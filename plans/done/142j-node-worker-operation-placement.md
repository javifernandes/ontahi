# 142j. Node Worker Operation Placement

Status: done

Canonical ID: `ontahi://plans/142j-node-worker-operation-placement`

Parent plan: [142h. Distributed Execution Topologies](../backlog/142h-distributed-execution-topologies.md)

Depends on: [142i. MessagePort And SharedWorker Browser Runtime](142i-messageport-and-sharedworker-browser-runtime.md)

Shapes: [Execution Topology](../../atlas/items/application-architecture-surface/execution-topology.md),
[Data Graph Execution Routing](../../atlas/items/application-architecture-surface/data-graph-execution-routing.md),
and [Operation Implementation Binding](../../atlas/items/model/operation-implementation-binding.md).

Roadmap position: **142.2**

## Objective and closure criterion

**Objective.** Move one portable Domain Operation to an identified Node worker by changing application composition.

**Closure.** One application composes its main runtime, Node worker, and independently mounted
HTTP receiver through the same `topology(...)` surface. The parity scenario changes placement
through configuration, and a failed explicit target returns an actionable failure without local
fallback. Close the explicit-placement stage after the API, lifecycle, and parity checks below pass.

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

### Resolved placement and nested invocation evidence

After the HTTP checkpoint, the fixture now uses Core's explicit Operation placement resolver.
Trusted composition binds Operation IDs to target IDs and supplies an existing Runtime Transport
per target. The resolver returns the selected route or a diagnostic for an unplaced Operation,
an unavailable binding, or an incompatible requirement. The fixture applies its shared Unit of
Work constraint at resolution and records rejected routes alongside selected ones. Admission
continues at the receiver through the existing Operation contract.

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
an execution receiver by semantic Operation identity within one family. Its composite invocation
route now resolves trusted placement first and delegates to an existing transport. Keep receiver
admission and graph authority at the target. Compare a second domain fixture before expanding
the resolver beyond explicit Operation-to-target mappings.

### 142.2.1 Declarative topology composition

Integrate the browser-proven MessagePort adapter, Node worker evidence, HTTP evidence from
[142.3](142l-independent-node-process-placement.md), and the explicit resolver behind one
app-facing composition boundary. The snippet uses the exports exercised by the fixture. The Node
adapter remains in a private workspace package behind its Node-only entrypoint.

```ts
import { externalTarget, inProcess, topology } from '@ontahi/core/runtime/protocol';
import { nodeWorker } from '@ontahi/runtime-browser/node';

const deployment = topology({
  targets: {
    main: inProcess({ receiver: mainReceiver }),
    compute: nodeWorker({
      entry: new URL('./evaluation-worker.mjs', import.meta.url),
      data: { filename },
    }),
    remote: externalTarget(remoteTransport),
  },
  defaultTarget: 'main',
  placements: {
    'Submission.evaluate': 'compute',
  },
});

const runtime = await deployment.start();
try {
  await runtime.invoke('Submission.submit', { submission: submissionRef });
} finally {
  await runtime.close();
}
```

The application supplies the worker entrypoint, its local runtime bindings, and the connection
to an HTTP receiver started independently. A Node adapter owns thread and MessagePort lifecycle.
Core owns composition and resolution over target interfaces. The default applies only when the
Operation has no explicit placement. The receiver retains existing admission and `exposure`
semantics in all three cases.

```mermaid
flowchart LR
    App["Application topology"]
    App --> Life["Mount and close declared targets"]
    App --> Resolver["Resolve Operation ID to target"]
    Resolver --> Main["Main receiver · direct"]
    Resolver --> Worker["Worker receiver · MessagePort"]
    Resolver --> HTTP["Independent receiver · HTTP"]
    Resolver --> Reject["Missing or incompatible target"]
```

- [x] Provide a runnable consumer example and its architecture diagram as acceptance evidence.
- [x] Changing only `placements` switches the same nested Operation between the three targets.
- [x] The consumer composition uses a worker entrypoint and config. Channel creation, handoff,
      and worker shutdown belong to the adapter.
- [x] An explicit `defaultTarget` covers unplaced Operations. Unknown targets fail configuration
      validation before startup, and an unavailable explicit target fails the call without fallback.
- [x] Closing the topology releases its owned worker and port. A failed startup cleans up any
      targets already started. Externally mounted HTTP receiver lifecycle remains host-owned.
- [x] Existing parity and failure scenarios pass through the same API, including receiver denial,
      incompatible UnitOfWork requirements, worker termination, and a lost HTTP reply after commit.
- [x] Route evidence preserves the configured destination, selected transport, actual execution
      owner, and parent/child exchange IDs across the three configurations.

The executable consumer example is `message-port.node.integration.mjs`. Core tests cover
initial validation, explicit defaults, and reverse-order teardown. The Node proof checks that
a real worker terminates on close and that a first worker is torn down if a second fails to
mount. The HTTP test keeps startup and teardown of the external process under test-host control.

### Follow-up boundary

This closes the explicit-placement composition stage. Admission-policy evolution, runtime
discovery, scheduling and worker pools, distributed UnitOfWork, runtime visualization, and the
local embeddings workload are separate work. Carry forward the correlated route evidence and
the existing candidate workload below.

## Non-Goals

1. Independent-process transport semantics are established by 142.3. This slice consumes an
   already-mounted HTTP receiver without provisioning it.
2. No worker pool, autoscaling, actor placement, or population partitioning.
3. No generic distributed transaction or transparent JavaScript closure transfer.
4. No storage replication or migration of in-flight work.
5. No general service discovery or mutable control plane.

## Verification

- [x] Monolith and worker configurations run the same behavioral scenario and domain source.
- [x] The selected Operation executes on a distinct real worker thread.
- [x] A negative test fails if local fallback executes the selected Operation.
- [x] Runtime identities and cross-boundary correlation are observable.
- [x] Portable Refs and inputs reconstruct through the receiving model rather than transferring
      graph objects, database handles, Effect closures, or mutable JavaScript references.
- [x] Unsupported UnitOfWork or authority guarantees reject before effects execute.
- [x] The worker integration exercises startup failure, termination during dispatch, and teardown.
- [x] Changing topology requires only composition and placement configuration.

## Closure

[The Node integration](../../packages/runtime-browser/src/transport/message-port.node.integration.mjs)
covers the three placements, nested invocation correlation, failure without local fallback, and
receiver-side rejection. [PR #447](https://github.com/javifernandes/ontahi/pull/447) delivered
declarative composition. Caller abort and timeout are transport outcomes. Cancelling admitted work
across runtime boundaries remains a lifecycle question.

## Follow-up questions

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
