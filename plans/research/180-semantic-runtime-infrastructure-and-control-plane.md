# 180. Semantic Runtime Infrastructure And Control Plane

Status: research

Canonical ID: `ontahi://plans/180-semantic-runtime-infrastructure-and-control-plane`

Parent plan: [Distributed Execution Topologies](../backlog/142h-distributed-execution-topologies.md)

Related plans:

1. [142h. Distributed Execution Topologies](../backlog/142h-distributed-execution-topologies.md)
2. [77. Domain Topology And Ontahí Explorer Layers](../next/77-domain-topology-and-graphos-layers.md)
3. [148. Ontahí Devtools Runtime Inspection](../backlog/148-ontahi-devtools-runtime-inspection.md)
4. [120. Environment Resources And Semantic Bindings](../next/120-ontahi-environment-resources-and-semantic-bindings.md)
5. [150. Ontahí Devtools Semantic Console](../backlog/150-ontahi-devtools-semantic-console.md)
6. [154. Semantic Program Kernel And Distributed Evaluation](154-semantic-program-kernel-and-distributed-evaluation.md)
7. [160. Semantic Modules, Composition, And System Boundaries](160-semantic-modules-composition-and-system-boundaries.md)

Shapes: [Execution Topology](../../atlas/items/application-architecture-surface/execution-topology.md).

Roadmap position: **142.5**

## Objective and closure criterion

**Objective.** Explain topology and its guarantees through semantic queries, then evaluate authorized changes.

**Closure.** Document what the reflection, simulation, and local mutation experiments proved and decide which responsibilities Ontahí should retain or delegate.

## Summary

Investigate whether Ontahí can represent the infrastructure executing an Application as an
inspectable semantic system and, only after read-only evidence and simulation, support authorized
topology changes. Preserve bidirectional traceability between domain meaning, behavior, execution
placement, runtime instances, resources, guarantees, and physical hosts.

This is a separate long-horizon research direction. It must not increase the scope of MessagePort,
SharedWorker, or Node worker experiments.

## Responsibility boundaries

1. Plan 142h owns concrete execution-topology experiments and placement guarantees.
2. Plan 77 owns layered navigation and visualization of semantic application structure.
3. Plan 148 owns bounded read-only runtime diagnostics; it does not become an administrative API.
4. Plan 120 owns requirements, capability/resource bindings, and the boundary with external
   provisioning; it explicitly does not implement a cloud control plane.
5. This plan owns the possible shared reflection model, simulation, administrative authority,
   desired/observed state, and later reconciliation research.

## Research thesis

```mermaid
flowchart TD
    S["Semantic application"] --> E["Execution topology"]
    E --> I["Runtime infrastructure"]
    I --> O["Observed state"]
    S --> Q["Bidirectional semantic queries"]
    E --> Q
    I --> Q
    O --> Q
```

From an Operation, a consumer should eventually ask where it can and did execute, which resources
and guarantees constrained placement, and what becomes unavailable if a runtime disappears. From a
runtime or host, a consumer should ask which Operations, graph segments, and active invocations
depend on it. These answers must not expose credentials or pretend an ephemeral observation is
durable domain state.

## Dependency-driven phases

```mermaid
flowchart LR
    A["Concrete browser and Node topologies"] --> B["Runtime identity and capabilities"]
    B --> C["Infrastructure semantic-model checkpoint"]
    C --> D["Read-only reflection"]
    D --> E["Devtools + CLI projections"]
    E --> F["Topology validation and simulation"]
    F --> G["Mutable local topology"]
    G --> H["Infrastructure projection/materialization"]
    H --> I["Reconciliation and optimization"]
```

### Phase 1: evidence checkpoint

Wait for SharedWorker, worker_threads, and independent-process evidence. Inventory runtime identity,
kind, application version, implementations, capabilities, connections, graph segments, authority,
storage/resource bindings, active invocations, lifecycle, and health. Distinguish declared,
resolved, discovered, and observed topology.

#### Classroom placement evidence

The [Classroom integration fixture](../../packages/runtime-browser/src/transport/message-port.node.integration.mjs)
joins the following records locally by Runtime Protocol request ID.

| Evidence          | Source                     | Meaning                                                                                                             |
| ----------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Declared target   | Trusted composition        | Explicit Operation placement or the default target.                                                                 |
| Resolved route    | Topology decision          | Selected target and transport, or rejection with the unmet caller requirement when known.                           |
| Observed receiver | Receiver invocation record | The worker thread or independent process that entered the Operation. The local thread uses the same evidence shape. |
| Caller outcome    | Runtime Protocol exchange  | Completed, Operation failure, protocol rejection, or reply unavailable.                                             |

The parent request ID links `Submission.submit` to `Submission.evaluate`. A selected
route can fail receiver admission without any observed evaluation. When HTTP loses its
reply after a commit, receiver entry and the graph write are observable while the caller's
outcome remains unavailable. A receiver entry records execution evidence without asserting
that the Operation completed.

The fixture's process and thread identifiers are local evidence. It does not discover other
runtimes or establish stable runtime identity. The projection is read-only and lives in the
test host. It omits payloads, credentials, resource usage, and raw error messages. Before a
product surface exposes internal evidence, separate feature enablement from authority over
which execution, resource, and diagnostic fields a caller may inspect.

#### Placement evidence in an invocation response

A caller can request `execution-placement.v1` in the Runtime Protocol envelope's
`accepts` list for immediate or durable Operation invocations. The host opts in and
authorizes disclosure per request. The receiver projects observed identity in its
own trusted context. A topology reports the configured source, selected target, and
returned outcome, with observed identity only when the receiver supplies it.

Classroom sends the nested evaluation's evidence back with the ordinary submit result.
The same Operation result remains available when the caller does not request placement,
the host has it disabled, or the authorization check denies disclosure. Placement
metadata is bounded and contains no inputs, outputs, credentials or raw error messages.
An invocation that loses its response needs a separate inspection path for later lookup.

### Phase 2: semantic-model checkpoint

Test whether existing Ontahí Entities, Relations, Values, Operations, Selections, Queries, Events,
and Projections can represent infrastructure naturally. Compare persistent identity with ephemeral
runtime projections, time-series observations, and historical events. Avoid introducing a second
unrelated object model merely because the subject is infrastructure.

#### Classroom topology queries

The [Classroom fixture](../../packages/runtime-browser/src/transport/classroom-topology.test-support.mjs)
uses Ontahí Entities, Relations and Queries to read a host-local, in-memory projection of the
composition and its mounted runtimes. The target ID belongs to the composition. The instance
ID belongs to the lifetime of the mounted thread or process. Each query snapshots the
host's known instances.

```mermaid
flowchart LR
    P["OperationPlacement"] -->|"target"| T["ExecutionTarget"]
    T -->|"operations"| P
    T -->|"instances"| I["RuntimeInstance"]
```

The same queries run before an invocation with in-process, Node worker and HTTP targets.
Starting at `Submission.evaluate` shows the configured target and its current instances.
Starting at the target shows its dependent Operations, including assignments through the
default route. After a worker exits, the host removes its instance and both queries still
show the assignment. Invocation evidence remains available separately through request
correlation. The next reflection checkpoint can define how an authorized consumer reads
these relations and how a host represents health when it cannot observe termination directly.

### Phase 3: read-only reflection

Define the smallest provider-neutral contract needed by Devtools, Explorer, CLI, and agents. It
must explain effective and rejected placements, connected runtimes, active invocations, resource
bindings, and affected semantic subjects. Reflection remains authority-filtered and secret-free.

The first `runtime.topology` v1 request returns a snapshot of configured targets, known
connected instances and effective Operation assignments. The host installs the handler
and checks trusted request context before reading the projection. The response schema
selects only contract fields. The read is a point-in-time view of what the reporting
host knows about its instances.

Devtools loads this contract in an opt-in Topology view. The Classroom CLI consumes the
same client over HTTP and emits JSON. The Journal demo enables the view on its local,
single-user SharedWorker connection.

[Graph Storage Topology and Partitioning](142n-graph-storage-topology-and-partitioning.md)
tracks storage binding reflection and how Entity placement affects persistence guarantees.

### Phase 4: consumers

Project the same contract into layered Explorer/Devtools views and a headless CLI. A terminal
process is not assumed to have direct access to browser-local runtimes; explicit authorized
diagnostic bridges remain deployment concerns.

#### Read-only checkpoint closed

[PR #458](https://github.com/javifernandes/ontahi/pull/458) completes the read-only
checkpoint. Classroom provides the semantic dependency queries and the CLI proof.
Devtools and CLI consume the authorized Runtime Protocol contract. Journal and TodoList
show known connections. The topology composition derives destinations and placements
while the host supplies scoped observations and authorizes disclosure.

The next checkpoint in this plan is simulation. The storage projection proceeds under
[142.7](142n-graph-storage-topology-and-partitioning.md).

### Phase 5: simulation before mutation

Validate and diff proposed topologies, identify affected Operations and guarantees, reject missing
capabilities or authority, and explain impact before any administrative action exists.

### Phase 6: mutable local topology

Use a local Node supervisor as the first control-plane proof: add workers, observe registration,
route future invocations, drain one worker without abandoning active work, and return to the
original topology. Routing future work, creating instances, moving state, and migrating in-flight
work remain separate operations.

### Phase 7: materialization and reconciliation

Compare levels of responsibility: describe, validate, project deployment artifacts, apply an
approved change, and continuously reconcile. Ontahí may ultimately own semantic requirements and
validation while delegating Docker, Kubernetes, Terraform/OpenTofu, CloudFormation, or provider
resources to external systems.

## Non-Goals

1. No control-plane implementation before real multi-runtime evidence.
2. No mutation hidden inside Plan 148 diagnostics or read-only reflection.
3. No cloud provisioning in the first mutable experiment.
4. No credentials, secrets, provider configuration, or raw infrastructure APIs in domain models.
5. No assumption that routing new invocations migrates state or in-flight execution.
6. No autonomous infrastructure changes without separate administrative authority, planning,
   approval, audit, idempotency, limits, and rollback semantics.

## Verification

- [x] Browser, Node thread, and independent-process evidence exists before the model checkpoint.
- [ ] Declared, resolved, discovered, and observed topology have non-overlapping meanings.
- [ ] Existing semantic primitives are evaluated before a new infrastructure object model.
- [x] One authority-filtered, secret-free reflection contract serves two independent consumers.
- [x] Domain-to-runtime and runtime-to-domain dependency queries are both demonstrable.
- [ ] Simulation detects at least missing capability, authority incompatibility, unsupported
      transaction guarantee, and affected active invocation before mutation.
- [ ] The first mutable proof changes only a local Node worker topology and distinguishes routing,
      lifecycle, state movement, and in-flight migration.
- [ ] Administrative authority and read-only inspection remain separate.
- [ ] External materialization adapters remain replaceable and provider details stay outside the
      semantic application model.

## Open Questions

1. Which topology concepts deserve stable Entity identity and which are live projections or Events?
2. Can an infrastructure Module remain inspectable when the inspected application is unavailable?
3. Where do desired topology, observed topology, and reconciliation state live?
4. Which reflection data is protocol-portable and which must remain host-local?
5. Can topology variants reuse existing experimentation without making deployment policy a domain
   input?
6. What is the minimum administrative authority model for drain, scale, place, validate, and apply?

## Evidence from portable targets and administrative authority

The [WASM research](142m-webassembly-portable-execution-targets.md) can provide evidence on
compatibility and capabilities for simulation. Use existing topology evidence for the current
phases. When testing mutable topology, distinguish permission to relocate an Operation from
permission to change domain policies, disclosure, resource budgets or graph authority. A
simulation should explain a denied relocation, and apply should revalidate at the responsible
boundary. Record actor, approved configuration, and outcome of apply or rollback. Scope reflection
and diagnostic visibility separately from permission to change configuration.

See [distributed authority](../backlog/153a-model-execution-security-and-authorization.md#deferred-research-on-distributed-authority)
and [execution eligibility](158-semantic-execution-context-governance-and-evidence.md#deferred-research-on-execution-eligibility).
