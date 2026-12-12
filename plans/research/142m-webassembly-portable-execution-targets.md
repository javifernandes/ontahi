# 142.6. WebAssembly, WASI, and Portable Execution

Status: research

Canonical ID: `ontahi://plans/142m-webassembly-portable-execution-targets`

Parent: [Distributed Execution Topologies](../backlog/142h-distributed-execution-topologies.md)

## Objective and closure criterion

Determine how much of an Ontahí application survives a change of execution engine, using the
Classroom placement fixture from [PR #447](https://github.com/javifernandes/ontahi/pull/447).
Close with a comparison of the integration boundaries, runnable evidence for the chosen
experiments, and explicit limits on semantic identity, contract, behavior, and source portability.
This is a deferred investigation. The existing placement, browser recovery, and Plan 180 tracks
can advance independently.

## Three integration boundaries

```mermaid
flowchart TD
    O["Submission.evaluate"] --> R["142.6.1 · Resource binding"]
    O --> I["142.6.2 · Implementation binding"]
    O --> P["142.6.3 · Topology target"]
    R --> E["Conformance and execution evidence"]
    I --> E
    P --> E
    E --> C["180 · Runtime infrastructure research"]
```

### 142.6.1 Resource binding

**Objective.** Keep the existing TypeScript receiver and Operation. Move a deterministic
computation behind a resource interface, such as a Wollok interpreter or submission test runner.
Compare the existing binding and the WASM binding in the same host and placement. Explore local
embeddings as another workload if the evaluator already gives a clean control.

**Closure.** Equivalent inputs and failures produce equivalent domain results. Record the imports
granted to the component and verify that graph access, admission, and UnitOfWork stay with the
host. Use [contextual resource bindings](../current/165-contextual-resource-bindings-and-reusable-configuration-modules.md).

### 142.6.2 Implementation binding

**Objective.** Keep the Operation ID, schemas, and receiver, then swap the evaluator body for a
component. Use one conformance suite for the TypeScript and cross-language implementations.
Try the same TypeScript source as an independent probe of bundling, Effect, async, cancellation,
and host API compatibility.

**Closure.** Record which contracts and behaviors survive, including domain failures, ref
materialization and graph effects. Record concrete source portability limits separately from
cross-language conformance. Relate the findings to
[Operation Implementation Bindings](../current/163-operation-implementation-bindings-and-variants.md).

### 142.6.3 Topology target

**Objective.** Move the same selected implementation across a receiver boundary using the
`TopologyTarget` lifecycle and a `RuntimeTransport` adapter. Compare an embedded component,
a separate host with Wasmtime, and a component-backed receiver over the existing Runtime Protocol.
Distinguish host-provided receiver semantics from a future WASM-native execution engine.

**Closure.** Show whether composition alone can select the target while preserving receiver
admission, compatibility checks, correlation, close/startup cleanup, and explicit rejection for
unavailable placements. Keep authoritative mutation at the graph owner unless the target can
satisfy the required UnitOfWork. Document any necessary Core seam and the evidence for it.

## Contract projection and capabilities

Compare a generic invocation envelope with typed WIT interfaces projected from Ontahí schemas.
Include records, variants, declared failures, refs, async, streams and versioning. Record which
semantics need Ontahí metadata or host enforcement, including identity, graph relationships,
durability, transaction scope and authority. Entity access can be studied through scoped refs and
host-provided graph interfaces. Keep Ontahí declarations as the semantic source.

An import grants a material capability from the host. Each graph, nested Operation, or resource
action still needs the relevant authority and disclosure checks. Use the
[authorization research](../backlog/153a-model-execution-security-and-authorization.md) to record
what the component may receive and what the receiver must enforce.

## Evidence and tool selection

Use the existing main, worker and independent HTTP receiver cases as controls. Hold the workload
and graph fixture constant where possible. Record engine, host, transport, implementation, storage
and isolation independently. Measure cold start, warm latency, memory, transfer overhead and
failure behavior under equivalent workloads. Include denied access, component traps, timeout or
cancellation, and failure before an authoritative graph write.

When the research is pulled, pin working versions and compare Wasm Core, the Component Model and
Canonical ABI, WASI 0.2 and 0.3, Wasmtime and Rust tooling, and Jco/ComponentizeJS. Evaluate Spin,
wasmCloud and runwasi/Kubernetes separately for hosting and orchestration requirements. Initial
references are [WASI](https://wasi.dev/), the [Component Model guide](https://component-model.bytecodealliance.org/)
and [Wasmtime](https://docs.wasmtime.dev/).
