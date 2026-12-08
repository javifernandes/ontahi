---
id: ontahi.model.model-backed-operation-execution
kind: concept
title: Model-Backed Operation Execution
parent: ontahi.model.domain-operation
status: shaping
horizon: next
supports:
  - ontahi.model.domain-operation
  - ontahi.model.operation-invocation
  - ontahi.model.operation-execution-resilience
  - ontahi.model.operation-implementation-binding
  - ontahi.runtime-capability-model
  - bookops.semantic-editorial-experience
typeOf:
  - spec-workstream-atlas.atlas-model.model-item
relatedPlans:
  - bookops://plans/99-semantic-editorial-workflows
  - ontahi://plans/100f-operation-invocation-capability
  - ontahi://plans/125-ontahi-ai-operations
  - ontahi://plans/125a-model-execution-resource-governance
  - ontahi://plans/153-model-backed-todo-command-spike
  - ontahi://plans/153a-model-execution-security-and-authorization
  - ontahi://plans/153b-declarative-operation-context-scope
  - ontahi://plans/155-declarative-basic-entity-mutations
  - ontahi://plans/156-model-backed-domain-operation-executor
  - ontahi://plans/162-operation-execution-resilience
  - ontahi://plans/163-operation-implementation-bindings-and-variants
  - ontahi://plans/170-model-tool-projection-and-agentic-operation-execution
migratedFrom: bookops://atlas/model/model-backed-operation-execution
sourceCommit: 67713696
---

[[ontahi.model.model-backed-operation-execution|Model-Backed Operation Execution]] lets a model
interpret an existing [[ontahi.model.domain-operation|Domain Operation]] contract without creating a
parallel AI command layer. The operation keeps its identity, typed input and output, authority,
contracts, and canonical invocation result while runtime composition selects a model-backed
executor instead of, or together with, ordinary code.

This is a native execution mode, not an overlay on the application. A caller invokes the same
semantic operation whether its current implementation is code, a model, an external system, or a
composition. Implementation mode must remain separate from execution lifecycle: any implementation
may be immediate, durable, or streamed.

Natural-language intent resolution is adjacent but distinct. Text or voice may resolve into a
typed [[ontahi.model.operation-invocation|Operation Invocation]], or an editorial agent may propose
a reviewable batch of invocations. Once resolved, the canonical dispatcher should apply the same
validation, authority, policy, routing, and result semantics as a call authored directly in code.

A model executor needs reflected declarations for allowed graph sources, tools, output validation,
budgets, trace and citation requirements, evaluation policy, and approval boundaries. Long-running
agents may also receive private runtime resources such as a filesystem, object store, memory, or
resumable workspace. Those resources have explicit scope and lifecycle; they are not authoritative
Entity state.

A model-visible tool is a provider-facing projection of an explicitly granted Ontahi capability,
not a second application API. A provider tool call remains untrusted until the runtime maps it to a
canonical Graph Read, Graph Command, Operation Invocation, or Interaction request; validates its
arguments; rechecks Principal, receiver, contextual scope, and host policy; and dispatches it
through the ordinary runtime. Provider tool names, call IDs, and message envelopes remain adapter
details. A bounded agent loop may dynamically choose among those capabilities while the invoked
parent Operation retains its identity and typed result.

The design may support a progression from a soft semantic contract, through a prompt-backed
implementation, toward a hardened implementation with stronger evidence or deterministic code.
That progression describes implementation maturity, not whether the operation is durable.

## Contextual Domain Operation Proof

Plan 156 selects `TodoList.suggestNextItem` as the first direct executor proof. The caller invokes
one typed read-only Domain Operation. Application composition supplies either a model-backed or
code-backed implementation without changing the Operation identity, input/output schemas, canonical
invocation, or caller. The model binding receives only an authorized host-assembled projection of
the selected list and its current items; it has no graph or mutation authority.

The later `TodoList.createFromGoal` example extends the shape from typed computation to effects.
There, a model may generate a validated checklist draft, while Ontahi-owned execution checks
authority and preconditions, performs canonical mutations, evaluates observable postconditions,
and returns actual persisted Refs. Model output proposes content; it cannot establish that an
application fact or postcondition is true.

Implementation evidence now confirms the contextual proof. Core exposes a provider-neutral model
Operation executor that carries the selected contract, input, bounded context, output schema, and
cancellation into the existing `ModelProvider` seam. The entity operation authoring API `operation.model` derives the model contract from the same
input and output that client code sees. The declaration holds instructions, the explicit context
assembler, and a semantic output guard. Application composition registers the generic provider
capability. When the provider is absent, the optional code fallback receives the same bounded
context. A provider error surfaces through the normal operation failure path.

Provider availability is a deployment choice. Comparing context variants in one deployment needs
explicit variant selection, observable implementation identity, and the same typed contract for
each variant. A missing-provider fallback alone cannot express that experiment.
Graph Schema validation and Todo's duplicate/context guards run before a suggestion succeeds. The
UI consumes the result only as an editable draft, and a local
`qwen3.5:0.8b` Ollama trial exercised the canonical invocation without persistence.

The evidenced package boundary is deliberately narrow: generic provider execution and typed output
validation belong to Core, while prompts, context assembly, and semantic quality guards remain
Operation/application concerns and provider selection remains composition policy. Declarative
context, authorization hardening, resource
governance, and simultaneous rollout variants remain separate work.

Provider selection may now remain static or be resolved from each invocation input through a typed
Effect. The application context assembler must succeed, including any authorization it owns, before
Core asks it to resolve a provider. The result then passes through the same governed executor,
validation, usage-evidence, and cancellation path. Resolution repeats for each resilience attempt,
so persisted configuration and credential rotation can take effect without exposing configuration
or secrets as semantic Operation input. The application still owns how domain identity maps to
provider configuration; generic scope derivation and secret storage remain later concerns.

Provider portability is now exercised by four server adapters behind the same `ModelProvider`
contract: local Ollama, DeepSeek's Responses-compatible API, Anthropic Messages, and OpenAI
Responses. Anthropic and OpenAI receive the same reflected JSON Schema through their native
structured-output fields, while Core still performs canonical Graph Schema validation. Provider
URLs, model identifiers, credentials, HTTP envelopes, and output extraction remain composition and
adapter concerns rather than reflected Operation semantics. This variation supplied the first
Resource Governance evidence. The four adapters now report a small normalized resource-usage
record containing provider/model identity and whichever token, cache, reasoning, and duration
measurements the response makes available. Intent Resolution keeps multiple calls as distinct usage
records on its canonical result and Devtools presents them beside the semantic outcome;
model-backed Operations expose the same record through an optional reporting port.

Plan 158a added runtime-owned correlation, semantic owner, Resource-attempt identity and admitted
origin provenance. Plan 125a now supplies the first enforcement proof: a host-owned invocation
envelope reserves a bounded number of attempts before provider disclosure and narrows the output
generation ceiling across all four adapters. Nested scopes compose by minimum and successful usage
shows its admitted ordinal and effective limits. Monetary cost, durable accounting, aggregate
Principal or tenant quotas, and explicit evidence quality remain outside this invocation-local
contract.

Resource evidence is now an adjunct of the Runtime Protocol response rather than part of an
Operation's semantic output. Model-backed Operations and Intent Resolution feed the same
invocation-local capture path, while a receiver-owned `none | summary | debug` policy controls what
crosses the client boundary. `none` is the default; `summary` omits provider/model binding, causal
identity, and admission details; `debug` is intended for trusted development surfaces. Nested
scopes may narrow but not widen disclosure, and this observational capture does not imply durable
storage or accounting.

Invocation-local evidence counts admitted attempts independently from provider usage callbacks.
Failed calls that report no tokens still consume and expose an attempt, while a later retry keeps
its own Resource-attempt identity. Aggregate token and duration totals are omitted when any admitted
attempt lacks that measurement, preventing partial provider evidence from being presented as a
complete execution total. This is attempt accounting only: retry selection, durable quotas,
pricing, and authorization remain separate policies.

## First Bounded Proof

Plan 153 shapes a typed interpreter operation whose model-backed implementation produces a
proposed invocation for the Todo application. [[ontahi.model.intent-resolution|Intent Resolution]]
is its domain behavior; model-backed execution is its implementation mode. The authoritative
mutation remains a separate invocation of an existing Todo operation through the canonical runtime.

Context assembly initially runs in code from typed inputs and authorized graph reads. It projects
relevant schema, available operation contracts, and bounded instance data. A future declarative
scope may describe which graph region is relevant; it cannot expand authority. Plan 153b owns that
investigation after the manual context provides evidence.

A replaceable model-provider binding handles model interaction. Context fetching, output contract
validation, allowed-operation enforcement, and dispatch remain Ontahi/application responsibilities.
Provider message and tool-call formats must not become a second operation language. The spike
starts with a local Ollama adapter and leaves broader provider integrations and public API shape open.

Strong authorization coupling and prompt-injection protection remain required follow-up work in
plan 153a before broader deployment. Existing authorization is mandatory in the spike; neither
prompt instructions nor validated output are a security boundary by themselves.

The local Todo spike now supplies initial implementation evidence through an example-owned runtime
capability: the caller invokes `TodoList.interpretCommand`, while composition supplies the model
provider and context builder. A code-backed replacement is exercised under the same operation
contract. This does not yet establish a generic Core executor-binding API. The first real-model
trial also distinguishes contract validity from semantic quality: a valid, permitted proposal can
still resolve the wrong human intention. Evaluation remains independent from schema validation.

The follow-up extracts provider-neutral interpretation and scope validation into Core. Per-operation
exposures can project simpler model arguments and bind them to canonical inputs: a title becomes
an existing Selection, while runtime-owned IDs and Refs never need model generation. This is an
argument projection at the interpretation boundary, not a second executable command language.
Todo still owns the explicit operation catalog, context reads, and binding policy; Ollama remains
outside Core. A Document rename proof exercises the same mechanism independently of Todo.

The canonical-request checkpoint supersedes those initial argument projections. Model output now
contains existing Graph Command or Operation Invoke requests directly, with refs and selections
copied from disclosed context. Provider-neutral interpretation and execution orchestration live in
Core; Todo configures authorized context, exposed contracts and validators. Ollama remains an
example-owned adapter. Simple provider-and-scope activation across arbitrary apps remains a design
goal, not an established public convenience API. Graph instruction interpretation remains distinct
from choosing a model as the implementation of a particular domain operation.

Model-visible Entity mutation schemas now project from the same Core mutation affordance used by
Runtime Protocol discovery and Devtools. Presentation and intentional narrowing remain local to
Model Support, but writable Fields, identity, conditions, defaults, nullability, generation, and
reference requirements are derived once from the Entity plus command policy. This removes a
parallel model-only mutation schema without turning discovery or schema validation into authority.

The next checkpoint composes interpretation with [[ontahi.model.operation-interaction|Operation
Interaction]]. Core prepares a canonical Read, Command, or Invocation. An unambiguous request
executes directly. When one missing or ambiguous argument can be enumerated from disclosed context,
the interpreter may return a typed choice whose options contain complete canonical requests. The
selected request is checkpointed, reauthorized, revalidated with the participant's choice as
evidence, and dispatched without another model call. Approval remains a separate opt-in host policy
for effects that require review; it is not the default for every model-produced mutation.
`model.command` starts this path, while `durable.operation` remains the shared inspection,
observation, and response contract across chat and Devtools.

Plan 153 ultimately closed on the adjacent Intent Resolution boundary. Its final runtime interprets
text into an existing canonical Graph Read, Graph Command, or Operation Invocation and then uses
ordinary dispatch. It does **not** select a model as the implementation of the invoked Domain
Operation. A later bounded experiment must prove that remaining hypothesis without requiring code
and model implementations to coexist simultaneously: replacement of one binding while preserving
the Operation contract is sufficient. Concurrent bindings belong only to later rollout, shadowing,
fallback, evaluation, or feature-flag policy.

Model calls also require operational governance after the executor seam is proven. Usage evidence,
budgets, limits, attribution, and redacted visibility should compose across model-backed Operations
and Intent Resolution without putting provider pricing or token formats into the Operation contract.
Plan 125a owns that later spike.
