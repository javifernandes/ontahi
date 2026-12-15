---
id: ontahi.model.domain-operation
kind: concept
title: Domain Operation
parent: ontahi.model
status: active
horizon: now
supports:
  - ontahi.operation-contracts
  - ontahi.authority-policies
  - ontahi.model.operation-invocation
  - ontahi.model.operation-execution-resilience
  - ontahi.model.operation-implementation-binding
  - bookops.semantic-editorial-experience
typeOf:
  - spec-workstream-atlas.atlas-model.operation
relatedPlans:
  - ontahi://plans/168-atlas-semantic-item-type-reconciliation
  - atlas://plans/146-package-manifest-and-classroom-model
  - ontahi://plans/71-ontahi-bookops-semantic-model-convergence
  - ontahi://plans/71c-ontahi-application-module-composition
  - bookops://plans/59-authority-scoped-domain-operations-over-the-data-graph
  - bookops://plans/68c-domain-operation-and-transport-api
  - bookops://plans/75-operation-result-contracts
  - bookops://plans/70-first-class-workflow-tier-in-architecture
  - ontahi://plans/77-domain-topology-and-graphos-layers
  - bookops://plans/78-first-class-authorization-and-relationship-policies
  - bookops://plans/79-graph-native-schema-dsl
  - ontahi://plans/100f-operation-invocation-capability
  - ontahi://plans/116-ontahi-selection-model
  - ontahi://plans/122-ontahi-developer-book
  - ontahi://plans/125-ontahi-ai-operations
  - ontahi://plans/74b-schema-native-operation-refs
  - ontahi://plans/142c-reflected-atomic-operation-execution
  - ontahi://plans/142d-existing-operation-refs
  - ontahi://plans/142e-portable-operation-condition-bridge
  - ontahi://plans/162-operation-execution-resilience
  - ontahi://plans/163-operation-implementation-bindings-and-variants
  - ontahi://plans/166-semantic-operation-receivers-and-bound-invocation
migratedFrom: bookops://atlas/model/domain-operation
sourceCommit: 67713696
---

## Definition

A Domain Operation names an application action in the language of the domain. Its
contract describes the input, the semantic result and expected failures. It may also
declare what authority, conditions and execution guarantees the action requires.
An [[ontahi.model.operation-invocation|Invocation]] is one application of that contract
to concrete input.

```mermaid
flowchart LR
  Input["Receiver and inputs"] --> Operation["Domain Operation"]
  Ingress["Ingress"] -->|adapts an external request into| Invocation["Invocation"]
  Invocation -->|applies| Operation
  Policy["Authority and conditions"] -->|govern| Operation
  Operation -->|contract| Result["Result or typed failure"]
  Operation -->|realized through| Binding["Implementation binding"]
  Binding -->|may compose| Work["Queries, Commands and Effects"]
```

Explore [[ontahi.operation-contracts|Operation Contracts]],
[[ontahi.model.operation-invocation|Invocation]],
[[ontahi.authority-policies|Authority and Policies]], and
[[ontahi.model.operation-implementation-binding|Implementation Binding]].

## Domain Operation and Command

|             | Domain Operation                                                                 | Command                                                            |
| ----------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Describes   | A named action and its domain contract                                           | A storage-independent change to Entity state or relationship facts |
| Carries     | Inputs, result or failures, plus applicable authority, conditions and guarantees | The semantic target, mutation and any structural preconditions     |
| Can compose | Queries, Commands, other behavior and Effects                                    | A focused mutation interpreted by the active runtime               |

A [[ontahi.model.command|Command]] can stand on its own. A Domain Operation can use
one or more Commands or return a [[ontahi.model.query|Query]] result. For example,
updating selected tasks to completed is a Command. `TodoList.completeAll` names
the action of completing a list's pending tasks, reports how many changed and can
emit the list-completed event. The domain action remains identifiable regardless
of how its implementation performs the updates.

## Contract and applicability

The Graph Schema describes the complete invocation input. An Entity Ref or
[[ontahi.model.selection|Selection]] can identify the participant a Domain Operation
acts on. Receiver metadata and bound syntax can make that participant explicit.
The invocation still carries the complete input. The receiver, the declaring Entity,
and the Principal attempting the action are distinct. A Selection receiver denotes
one invocation and does not by itself imply an invocation per member.

Input validation checks the shape of the request. For immediate Operations,
`graphSchema.existingRef(Entity)` requires the runner to resolve the referenced
participant under the applicable policy before the body. The definition rejects
`graphSchema.existingRef(...)` on durable Operations. The operations guide and
[receiver research](../../../plans/research/166-semantic-operation-receivers-and-bound-invocation.md)
describe the supported authoring forms and open questions.

Authority, preconditions and runtime capabilities govern whether the invocation can
proceed. A typed failure can express an expected domain rejection or an unavailable
execution capability. Defects and transport failures have their own reporting paths.

## Ingress

An Operation can declare an ingress that maps a request from an external surface to
its invocation. For example, `TodoList.completeAll` declares an HTTP POST ingress.
The application runtime interprets the ingress through its configured provider. The
request enters the Operation's validation and authority boundaries, and the same
contract can also be invoked from other supported surfaces.

Ingress describes how a request enters the system. Runtime routing and placement
determine where evaluation happens. See [[ontahi.runtime-protocol|Runtime Protocol]]
for the invocation envelope and [[ontahi.data-graph-execution-routing|Execution Routing]]
for how graph work reaches its authority.

## Implementation and lifecycle

```mermaid
flowchart LR
  Durable["Durable Operation"] -->|specializes the lifecycle contract of| Operation["Domain Operation"]
  Binding["Implementation binding"] -->|realizes the contract of| Operation
  Code["Code-backed implementation"] -->|can supply| Binding
  Model["Model-backed implementation"] -->|can supply| Binding
  Invocation["Operation Invocation"] -->|applies the contract of| Operation
  Runtime["Runtime at an eligible placement"] -->|evaluates| Invocation
  Runtime -->|uses| Binding
  Runtime -->|scopes current work with| Work["Unit of Work"]
```

Atlas records [[ontahi.model.durable-operation|Durable Operation]] as a conceptual
specialization of Domain Operation. It adds a start contract and an observable run
lifecycle. A model-backed implementation describes how the operation's behavior is
realized. These dimensions can compose when the selected runtime supports the combination.

An implementation realizes the contract. It can use code or a
[[ontahi.model.model-backed-operation-execution|model]] where the application declares
that binding. The binding can vary while the semantic invocation and its contract remain
stable. The [[ontahi.runtime-capability-model|Runtime Capability Model]] describes what
an execution environment can provide. Placement identifies where evaluation occurs.
[[ontahi.data-graph-execution-routing|Execution Routing]] explains how graph work
can reach the authority that owns it. The evaluator and the authority for a graph
effect may be at different placements.

A [[ontahi.model.unit-of-work|Unit of Work]] scopes the resources, Ref resolution and
mutation journal used by the current work. Nested immediate Operations can share that
scope. A transaction may use a child scope with provider resources. A durable run can
continue across several such scopes.

An immediate Operation can require atomic execution across several graph actions.
The runtime must provide the transaction boundary. A durable Operation definition
throws if it specifies `execution.atomicity: 'required'`. Scheduling and deferred
execution have separate lifecycles. The deferred run reports its own progress and result.

One invocation may have multiple attempts under
[[ontahi.model.operation-execution-resilience|Operation Execution Resilience]].
Retry rules govern eligibility and limits. Effect idempotency requires its own guarantee.

## Design goals and evidence

An Operation can provide evidence for several Goals. Specify the aspect being tested
and the guarantee the observation can support.

| Goal                                                           | What to check in an Operation                                                                                                                                                                                                    |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [[ontahi.goal.execution-independence\|Execution Independence]] | Compare the same contract and inputs at two eligible placements. Verify the observable result and required guarantees. The Gratitude Journal pilot preserves ordered entries and blank-input rejection across Node and Chromium. |
| System Integrity                                               | Exercise a failure inside an atomic change and check that the required invariant holds after rollback. Classroom's transfer is a bounded provider-backed example.                                                                |
| [[ontahi.goal.semantic-observability\|Semantic Observability]] | Check whether evidence identifies the invocation and explains its actual outcome. The local OTLP pilot showed that events supplied by the harness can distinguish retry histories. It did not establish production emission.     |

The [primary goals note](../../../docs/primary-goals.md) describes the design directions
and the limits of the current examples.

## Examples and further reading

- [Operations in the Ontahí developer guide](../../../docs/developers/02-core-concepts/07-operations.md)
  covers declaration, inputs, execution and observable outcomes.
- [Durable Operations](../../../docs/developers/02-core-concepts/09-durable-operations.md)
  describes the lifecycle and its guarantees.
- [Portable operation conditions](../../../plans/done/142e-portable-operation-condition-bridge.md),
  [existing Ref input resolution](../../../plans/done/142d-existing-operation-refs.md) and
  [reflected atomic execution](../../../plans/done/142c-reflected-atomic-operation-execution.md)
  retain implementation checkpoints and scope limits.
