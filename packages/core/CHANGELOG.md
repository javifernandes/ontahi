# @ontahi/core

## 1.0.0-alpha.36

### Minor Changes

- 33ea801: Compose mounted execution targets with explicit Operation placements and defaults through a
  transport-neutral topology API.
- f21fc47: Infer singleton topology targets and graph storage bindings, and display connected runtimes with their shared storage in Devtools.
- 2673160: Derive topology inspection targets and Operation placements from declarative composition while the host supplies authorized runtime observations.
- 09c53b6: Allow an Entity-backed host to run Tasks without an explicit checkpoint definition while dispatching explicit checkpoint Tasks to its worker. Both use the same Task persistence.
- 33ea801: Add a transport-neutral resolver for explicit Operation placement in trusted runtime composition.
- 17d91be: Reflect authorized storage nodes and graph persistence bindings in runtime topology snapshots and Devtools.
- 2673160: Include known client connections in authorized topology snapshots and render a selectable connection diagram in Devtools.
- 612c0a8: Add an authorized, read-only Runtime Protocol topology query and an opt-in Topology view in Devtools.

### Patch Changes

- 344eb30: Share the logical Task retry and backoff policy with browser checkpoint hosts.
- cc665b8: Expose shared operation declaration, ref materialization, and UnitOfWork primitives for runtime hosts.
- 344eb30: Expose browser-safe Event declaration and Task Event wait helpers to runtime hosts.
- 61fc32a: Export the canonical relationship fact validator so browser snapshot storage can validate persisted links.

  Reuse the entity mutation lifecycle across runtimes so browser relationship writes honor declared deletion policies.

- 344eb30: Share external-reference Task effect reconciliation with browser hosts and allow runtime Activity to reflect supported Task capabilities.
- 344eb30: Expose Task interaction materialization and response validation to browser runtime hosts.
- c91f340: Expose the Task snapshot projection and contract types to browser runtime hosts.

  Add a persisted publication marker to browser Task runtime references so cancellation and lease
  takeover respect publication already in progress.

- c481cae: Add opt-in Entity-backed TaskStorage for explicit Durable Operation checkpoints in SQLite, PostgreSQL, and MySQL, with recoverable worker leases and support for durable Interaction and timer waits. The same-store retained Event profile commits delivery acknowledgement together with the execution checkpoint.

  Add explicit atomic Event publication for business Operations when the Graph and retained Event runtime share a SQLite, PostgreSQL, or MySQL transaction.

  The Entity-backed task binding supports idempotent admission and retains ordered snapshots across hosts.

- bfbf1c0: Allow receiver-owned relational Selections to scope Graph Read. Reuse a bounded membership
  Selection as a guard for an exact-target update in an atomic Operation, with native in-memory
  and PostgreSQL execution and fail-closed provider capability checks.

  Successful guarded updates notify transaction-local observers and record only the changed
  target for committed observers. SQL membership guards preserve equality against null.

- 108a313: Expose portable Entity checkpoint persistence and task execution primitives so the same durable execution records and fencing contract can be used in browser hosts.
- 108a313: Expose the shared Task Interaction access-denied diagnostic for browser checkpoint hosts and reject invalid approval decisions. IndexedDB Entity workers can park an Interaction and resume the saved checkpoint after one actor-authorized response wins the claim.
- 108a313: Expose transaction-scoped retained Event delivery for Entity checkpoint hosts. The IndexedDB worker can persist the Event consumption and resume checkpoint in one commit and recover either cleanly after a rollback.
- 108a313: Share validation of durable Timer instants between server and browser checkpoint workers. The IndexedDB Entity worker can park a Timer and resume its saved checkpoint when due.
- 4a076a5: Expose the browser-safe Task Storage adapter and record helpers for runtime hosts.
- 2042d07: Expose the portable Task checkpoint step and the shared Effect context and runtime telemetry helpers through the Operation host entry point.
- 108a313: Expose the shared checkpoint-state validator to browser hosts. The Gratitude Journal demonstrates explicit Durable Operations through Entity-backed IndexedDB checkpoints.
- f2e6dcf: Allow authorized Runtime Protocol hosts to return optional placement evidence with an Operation response.
- 233416a: Add a read-only Runtime Protocol activity snapshot and optional Devtools display for immediate
  Operations tracked by a shared runtime.
- c708828: Compare nested Task Event correlation objects independently of JSON key order.

## 1.0.0-alpha.35

### Patch Changes

- 3d5b932: Add a LangGraph Assistant engine with host-defined tools, streaming model output and checkpointed open questions. The DeepSeek provider adds streaming chat with tool calls and token usage alongside structured generation.
- dd28a5a: Add opt-in Node workspace file tools for Assistant hosts. Enable listing, UTF-8 reads, and exact text patches under a chosen directory with an optional file filter.

## 1.0.0-alpha.34

### Patch Changes

- b9505a0: Add `assistant.engineTurn` to run an engine-backed durable turn with streamed progress, open-question suspension, and continuation through the existing Assistant binding.
- b6acae4: Add `assistant.writeHistory` to persist visible messages and the active run through the application's Data Graph transaction. Engine snapshot replays preserve message identity and order.
- b6acae4: Allow Assistant to attach history persistence to engine snapshot observation, correlate visible messages with the durable run, and write optional adapter metadata in the same Data Graph transaction.
- 8849e39: Expose built-in Assistant Conversation and Message Entities through `assistant.entities`, with ordered transcript history and durable run associations on the application's Data Graph.

## 1.0.0-alpha.33

### Patch Changes

- 705ff50: Add `assistant.nativeInput()` for Assistant engines with a built-in question capability. Bind the engine's open-text prompt to a durable Interaction without defining a model-facing tool.

  Supply a default open-question tool to Assistant start/resume bindings, with an explicit opt-out. Allow a native conversation service to bind directly to a durable turn with shared message progress and resource-evidence reporting.

- f5c2221: Expose `assistant.input` and `assistant.turn` from the server runtime. Applications can project an open question to an engine tool or bind a native question to a durable input Interaction, then resume the original turn with the claimed text reply and its persisted engine correlation.
- 93d5840: Expose an optional, host-projected context variant catalog through Runtime Protocol. Discover the
  catalog in a dedicated DevTools Settings section and share local overrides through the client
  transport session.
- 29d3272: Preserve the failure code of a failed model command task in the runtime client result so callers can distinguish a failed execution from an unobserved result.

  Allow model command bindings to present selected output after a successful operation.

## 1.0.0-alpha.32

### Patch Changes

- 5c713e3: Declare model-backed entity operations with `operation.model`. Reuse the operation's typed input and output for model execution and generated clients, with explicit context, instructions, validation, and an optional fallback when the host has no provider.
- 1d68aa7: Read a typed graph view from a hydrated operation input reference with `ref.read(view)`.
- 3257ca3: Keep the accepted storage revision when a replicated collection observation changes neither records
  nor frontier. PostgreSQL checks that revision without reloading the snapshot. Frontier-only
  advances still persist, and an observation based on a superseded revision is rejected.
- f3591d2: Allow operation inputs to use a plain map of schema fields. Normalize the map to an object schema for runtime validation, reflection, and generated client contracts.

## 1.0.0-alpha.31

### Minor Changes

- f12e263: Allow durable operation progress to carry resource usage summaries. Show the latest
  summary on the operation run in Devtools, including reported input and output tokens.

## 1.0.0-alpha.30

## 1.0.0-alpha.29

### Minor Changes

- 2320402: Support one-shot durable Task timers in LangGraph. A worker can discover and resume due PostgreSQL Task checkpoints independently of snapshot reads and observation. An Event wait can opt into continuing on timeout using the same polling entry point. Provider-idempotent retries compose with that timer to preserve the provider key and attempt budget across restart.
- 1c4801c: Expose LangGraph's `runEventsOnce()` for workers to discover retained Event waits and recover claimed Event continuations through PostgreSQL without client observation. Apply the updated Task schema for the Event discovery index.
- e177728: Journal Vercel Workflow submissions on the PostgreSQL Task and recover unlinked submissions through a host worker. Apply the updated Task schema for the submission discovery index.
- 9db4e3f: Support explicit Task timer transitions and opt-in Event timeout continuation with Workflow sleeps and persisted Task checkpoints. Timer waits require Task Storage with conditional updates and atomic timer claims by identity. Verify that provider-idempotent retry backoff preserves the run, provider key, and attempt budget after a Local World worker restart.

### Patch Changes

- 51e2178: Add a declarative derived Entity variant with revision-aware reads and guarded publication.

  Expose ResourceQuota as a server Entity declaration so it can be registered in the active application storage.

- 5a4c187: Add a ResourceQuota Entity and admit governed service calls through atomic quota reservations in the active Data Graph storage.
- 299d0e2: Add a server Operation for reconciling declared collection inputs by observation or accepted snapshot reuse.

## 1.0.0-alpha.28

### Minor Changes

- 3f8b320: Bind a collection observer declared by `replicated.source` to the active Entity storage. A
  replicated Entity source runner bootstraps or resumes the accepted collection and exposes its
  snapshot for publication. Existing row projections and explicit replica storage overrides
  remain supported.
- 1791748: Add a timer transition to explicit Tasks. PostgreSQL persists the deadline and resumes the same run from its saved checkpoint when due. PostgreSQL also supports continuing an Event wait on timeout, with one winner recorded under the worker lease. LangGraph and Vercel Workflow report these timer features as unsupported.

  Compose durable timers with checkpointed retries for provider-idempotent Task effects. The retry preserves the provider key and attempt budget across worker restarts.

## 1.0.0-alpha.27

### Minor Changes

- b3f3cd2: Declare replicated sources and derived output on server Entities. Prepare a publication diff from the
  declaration and apply it through Entity Mutation Commands inside the active Data Graph transaction so
  existing mutation Reactions run after commit. Declared dependencies order publications within a group.
  Declared dependencies also select the observed revisions that invalidate a derived checkpoint.
- e413691: Add a deterministic Entity publication diff with scoped omission coverage and caller-defined row equality.

  Apply publication diffs through the active Data Graph transaction with a portable revision claim and dependency order.

### Patch Changes

- bee2bb8: Export a reusable Durable Operation conformance harness and run it against the PostgreSQL Task worker.

  Expose conditional Task Storage updates and trusted runtime cancellation for supported executors.

- 1703d64: Use atomic Task Storage admission for explicit LangGraph tasks. Retain the prepared checkpoint after ambiguous external effects so equivalent start requests return the original run with `reconciliation-required`.

  Fence LangGraph execution writes with a Task Storage lease. A worker can recover an expired run from its Task checkpoint while late writes from the former owner are rejected.

  Support active-run cancellation for LangGraph with conditional Task Storage. Revoking the lease prevents later execution writes and preserves ambiguous admission for reconciliation.

  Renew the execution lease while a LangGraph invocation is active so long-running steps retain ownership.

  Resume LangGraph Tasks from retained Events with a configured durable Event Runtime and conditional Task Storage. Use the atomic Task checkpoint claim to prevent competing hosts from consuming the wait twice.

- 3400963: Propagate trusted webhook delivery identity and enforce atomic durable Task admission with in-memory and PostgreSQL storage. Add a provider-idempotent effect helper for explicit Task checkpoints. Apply the updated PostgreSQL Task schema before using the new storage adapter.

  Explicit Task steps using `effect.reconcilable` can also reconcile a remote write by external reference and retry once after confirmed absence.

  PostgreSQL can also run explicit Tasks in a separate polling worker and recover a checkpoint after the previous worker disconnects.

  The PostgreSQL polling worker can persist an Event wait and later resume it once from retained delivery.

  Durable Operation admission traces expose distinct run, delivery, request, and admission identities.

  Deferred PostgreSQL Tasks publish committed snapshots to observers in other processes.

  PostgreSQL Task workers can reclaim expired leases and cancel deferred runs while fencing stale worker writes.

- a480842: Trace runtime reads, commands, transactions, and Units of Work with the configured telemetry
  adapter. Report commits before post-commit work runs.

  Trace model resource attempts with distinct admission rejection and attempt failure outcomes.

  Link durable Task execution spans to the enqueue span and assign persisted execution ordinals
  with built-in Task storage. Apply the updated PostgreSQL Task schema SQL before upgrading.

## 1.0.0-alpha.26

### Major Changes

- 2f681d3: Remove the deprecated `@ontahi/core/data-graph` package export. Import portable graph APIs from
  `@ontahi/core` and focused runtime APIs from their documented `@ontahi/core/runtime/*` entrypoints.
  This completes `ontahi://plans/171a-data-graph-consumer-migration-and-compatibility-retirement` and
  the compatibility retirement described by `ontahi.source-code-organization`.

### Minor Changes

- 9759e4c: Add a provider-neutral replicated collection observer contract and in-memory acceptance runner with
  bootstrap, incremental, validation, repair, idempotent change application, and stale-writer
  protection. Persist accepted snapshots through a storage-owned compare-and-swap port, selecting the
  active Entity storage by default while retaining a custom-adapter escape hatch. This begins
  `ontahi://plans/172-replicated-collection-observer-and-acceptance-runner` and evolves
  `ontahi.model.replicated-versioned-model`.

## 1.0.0-alpha.25

## 1.0.0-alpha.24

## 1.0.0-alpha.23

## 1.0.0-alpha.22

### Minor Changes

- 74a238e: Allow replicated versioned model kernels and Materializer runners to hydrate accepted snapshots
  and dependency evidence across process boundaries.

### Patch Changes

- 43d823c: Move the in-memory Data Graph storage and execution adapter behind the runtime storage boundary
  while preserving all established package-root and `data-graph` exports.

  Implements `ontahi://plans/171-core-model-and-runtime-boundaries`.

- 93b700e: Move the Graph client cache behind the runtime client boundary and split its records, events,
  freshness, normalization, Entity storage, output storage, and reconciliation responsibilities while
  preserving the established cache API.

  Implements `ontahi://plans/171-core-model-and-runtime-boundaries`.

- 97f7a68: Move the generic Zod value-validation helpers to the new `@ontahi/core/value/zod` subpath. The
  historical `@ontahi/core/model/zod` subpath remains as a deprecated compatibility facade, and
  package-root exports keep the same identities.
- 4dcd21f: Harden portable Selection factories, returning mutations, named reads, and React read-shape
  handling while completing the Query and Selection model/runtime boundary extraction.

## 1.0.0-alpha.21

### Minor Changes

- 3935ac7: Add a provider-neutral in-memory acceptance kernel for replicated versioned models. Hosts can now
  record exact source and output frontiers, apply full or incremental results, detect replay, gaps,
  Materializer version changes and frontier conflicts, and preserve the last accepted JSON state
  after rejection or failure.

  Implements `ontahi://plans/169-replicated-versioned-models-kernel-and-materializer-spi` and shapes
  `ontahi.model.replicated-versioned-model`.

- 07a8020: Add a behavior-first Materializer SPI and in-memory runner for replicated versioned models. Hosts
  can calculate affected outputs from retained dependency evidence, derive full or incremental
  candidates, and request a safe rebuild when dependencies are unknown.

  Implements `ontahi://plans/169-replicated-versioned-models-kernel-and-materializer-spi` and shapes
  `ontahi.model.replicated-versioned-model`.

### Patch Changes

- 1cdbb9d: Move scalar Field authoring behind the portable Entity model boundary while preserving the existing
  `field` API and factory behavior.
- 8732f87: Move portable operation declaration vocabulary behind the model boundary while preserving the
  existing operation exports.
- 9738064: Move Graph and Domain Operation resolution behind the runtime operation boundary while preserving
  the established data-graph API.
- dd89e5e: Move value field picking behind the portable value-schema authoring boundary while preserving the
  existing `graphSchema.pick` API and model-aware inference.
- 83a145e: Reorganize portable Entity, Relation, query, expression, mapping, and value-schema internals behind
  the existing public API. Preserve recursive View schema inference, reject empty reference
  Selections, and keep generated Entity relation casts valid across the extracted type boundaries.

  Implements `ontahi://plans/171-core-model-and-runtime-boundaries`.

## 1.0.0-alpha.20

### Minor Changes

- 4541444: Let Domain Operations declare Entity-type or required Entity Ref input receivers, normalize them to
  portable reflected metadata, validate canonical receiver targets during application composition,
  and bind Entity Ref calls through the declared participant. Preserve legacy `graphOps.receiver` and
  unique-schema binding behavior with explicit precedence while rejecting canonical receiver
  redirection and unregistered targets.
- ce12994: Remove the legacy `graphOps.receiver` declaration and its normalized descriptor provenance. Migrate
  input receivers to the canonical Operation declaration, for example
  `receiver: { kind: 'input', path: 'list' }`. Explorer instance actions now consume only canonical
  receiver metadata, so Selection inputs no longer produce instance actions unless a future canonical
  receiver kind models them. Bound calls supply the receiver through the bound Ref and must omit its
  field from the invocation input. `graphOps.inputRefs` remains available for locator traversal
  metadata.

### Patch Changes

- 70cba55: Preserve canonical Operation receiver metadata in generated client declarations, and document and
  verify that bound React invocation lifecycle, cache keys, and invalidation receive the same complete
  Operation input as functional invocation.

## 1.0.0-alpha.19

### Minor Changes

- 246da5d: Add bounded exact-subject Task Run discovery across in-memory, PostgreSQL, MySQL, and Supabase Task
  Storage so server-owned application code can reconnect durable execution to domain context after
  losing the initiating Task Run reference.
- cc8e4e1: Add contextual Resource binding references and trusted invocation-scoped resolution so one stable
  Resource identity can select opaque configured instances without passing credentials through
  Operation input, reflection, or evidence.
- aa538e7: Allow model-backed Operations to resolve a `ModelProvider` from each invocation input through a
  typed Effect. Static providers remain supported, while dynamic resolution happens after context
  assembly and before the existing governed model executor.
- 3029e2d: Add governed non-model service attempts with per-resource admission limits, semantic attribution,
  safe Resource evidence, and opaque host-owned HTTP configuration. Model and service evidence share
  one discriminated attempt ledger while preserving model-specific metering.
  The released model-command v1 response keeps its existing model-only evidence shape while operation
  responses expose the generalized resource ledger.

  Display governed service attempts and summaries in Devtools without exposing service credentials or
  request payloads.

## 1.0.0-alpha.18

### Minor Changes

- e91ded6: Identify every immediate Operation execution attempt and link model Resource debug evidence to its containing Operation attempt.
- 084241d: Allow Domain Operations to declare compatible named implementations and a static dispatch choice
  inside one declaration while attributing the selected implementation to each execution attempt.
- a3c8aa9: Allow immediate Domain Operations to declare typed retry allowlists with bounded fixed or
  exponential backoff through reflected execution metadata.
- 306641f: Allow application environments to select a declared Domain Operation implementation through a
  trusted `operationBinding(...)`, with startup validation and reflected selection evidence.
- 471f2c0: Expose retry-exhaustion evidence on the final Operation execution attempt and guarantee that
  immediate cancellation interrupts pending backoff before another attempt starts.
- 823e87f: Count admitted model attempts independently from provider usage reports, preserve failed attempts
  across retries, and expose incomplete attempt accounting through Resource Evidence and Devtools.
- 4fa75fe: Allow atomic Domain Operations to combine their transaction boundary with execution retry policy,
  rolling back each failed attempt before opening the next boundary.

## 1.0.0-alpha.17

### Minor Changes

- 0f5b417: Add durable delayed-retry and terminal-failure outcomes for Event delivery, prove them through the
  provider-neutral conformance suite, and classify terminal HTTP egress responses without retrying.
- dd8cba4: Add an explicitly bounded, payload-free durable Event Delivery inspection capability and implement
  current-state snapshots for the PostgreSQL and MySQL Event Runtimes.
- 0454782: Add the transport-neutral managed Event egress kernel for durable subscription registration and
  single-claim processing through injected destination resolvers and transports.

### Patch Changes

- 59bb878: Apply receiver-owned Graph Read policy scopes to nested Relation populations before ordering,
  limits, and materialization across the in-memory, PostgreSQL, MySQL, and Supabase runtimes.

## 1.0.0-alpha.16

### Minor Changes

- 7eac013: Add invocation-scoped model Resource limits, preflight attempt admission, provider generation
  ceilings, typed exhaustion, usage evidence, and Devtools visibility.
- 35f8e2d: Add host-controlled Resource evidence disclosure for model commands and model-backed Operations,
  with safe defaults plus shared summary and debug Devtools projections.
- 1ad6d42: Add runtime-owned semantic execution correlation, receiver-admitted origin provenance, model
  Resource-attempt attribution, and Devtools rendering for model usage.

### Patch Changes

- ec78c01: Allow Next.js hosts to mount lazily composed application Runtime Protocol receivers without
  rebuilding family dispatch, and keep server-only Operations unreachable through that bridge.

## 1.0.0-alpha.15

### Minor Changes

- 471e2e4: Add provider-neutral Anthropic Messages and OpenAI Responses adapters with structured output,
  cancellation, timeout, and typed model failures.
- d87afb3: Expose provider-neutral model resource usage from OpenAI, Anthropic, DeepSeek, and Ollama, preserve
  every model attempt on Model Command results, and present token and duration measurements in
  Devtools. Model-backed Operations can observe the same usage through an optional reporting port.

## 1.0.0-alpha.14

### Minor Changes

- d1fab2d: Add `defineGraphReadPolicy` for typed select, filter, and order capability allowlists that lower to
  the canonical Graph Read policy shape.
- fa7968e: Add a provider-neutral model-backed Domain Operation executor with typed output validation.

## 1.0.0-alpha.13

### Minor Changes

- 45e3083: Complete open Graph Commands whose update/delete target is a parameterized Selection. Validate
  predicate and payload substitutions from Entity schemas, project authorized reference resolution
  through Model Support, and bind the same Holes from both Semantic Console dialects before lowering
  to the existing version 3 Graph Command protocol.
- 7a9bb92: Reflect Field value ownership and nullability as explicit, orthogonal semantics. Descriptors now
  distinguish caller-required, caller-optional, defaulted, receiver-generated, and derived values so
  generic authoring and future partial-program consumers can interpret an omitted value without
  reconstructing Field intent from schema wrappers.
- 69ccf41: Add a reusable Runtime Model Command client and let `OntahiGraphProvider` automatically invalidate
  overlapping Graph Reads for committed semantic effects from any execution on its Runtime Transport,
  including Model Commands and Devtools Console actions.

  Let Runtime transports describe their implementation kind and let Devtools compose and discover
  diagnostics directly from one routed Runtime Transport.

  Generate a portable client application catalog, retain it on Runtime Graph clients, and expose the
  resolved client session through `OntahiGraphProvider` so Devtools can discover Entities, identity,
  cache, and transport without duplicate host wiring.

- 116f3ea: Expose payload-free Event resume evidence on durable Task snapshots. Native Task observations now
  retain the Event wait, occurrence, delivery claim, and ingress provenance needed to explain a
  restart-safe continuation without exposing the Event payload.

  Devtools renders the Event wait, ingress-driven resume, and Task completion as one causal Operation
  activity with expandable JSON details.

- 5f213e4: Add a canonical Event-resume evidence helper for Task Runtime adapters and support retained,
  durably claimed Event waits in Vercel Workflow explicit executions.
- a35b2d0: Preserve model-proposed Operation applications across durable choice Interactions and substitute
  ambiguous Entity Ref Holes one at a time. Reauthorize continuation and execute only after every
  Hole is closed, without asking the model to reconstruct the invocation.

  Add a DeepSeek Responses API adapter with JSON Schema structured output alongside the local Ollama
  provider.

- 8a7eaec: Allow Model Support to propose open Graph Read applications with Entity Ref holes and resolve
  separate entity-match hints against authorized scoped candidates before canonical execution.
- 7eaddca: Pair Model Support graph policies with their scoped read and command exposures so applications can
  derive authorization dispatchers and the model catalog from one registration boundary. Keep dynamic
  catalog data receiver-local, infer full Model exposures from directly registered policies, and allow
  static graph-only activation without exposure factories or an empty scope callback. Read affordances
  can narrow inferred limits and modes or customize their presentation without rebuilding the canonical
  request schema. Generic interpretation guidance owns canonical protocol shaping and preservation of
  user-supplied string values, leaving application instructions focused on domain semantics.
- 0802a01: Add typed approval interactions with exact JSON-safe proposals and approve or reject responses to
  durable Operation runs.
- 3fdc296: Represent a Task suspended on a typed Interaction with an explicit `waiting` lifecycle state.
  Native and LangGraph execution now return to `running` only after one authorized, correlated
  response is atomically claimed, including after runtime recreation.

  Preserve waiting snapshots through Runtime Protocol transports, expose `isWaiting` from
  `useDurableOperation`, and keep observation active until the run reaches a terminal state.

- c275332: Resolve model output into an envelope containing existing GraphCommandRequest or OperationInvokeRequest contracts. Parse with the existing protocol parsers, derive invocation inputs from operation declarations, revalidate scope before dispatch, and forward canonical requests without domain argument translation. Expose scoped graph commands through canonical request schemas and validators.
- f335200: Carry client-local Graph Read refresh causality from semantic React invalidation into Runtime Transport diagnostics. Group causally refreshed reads and terminal operation metadata into one semantic Activity entry instead of duplicating them as top-level activity. Organize operation detail into Progress, Effects, and Runtime views so concrete refresh consequences remain distinct from lifecycle messages and lower-level protocol evidence.
- db4b8c9: Carry bounded mutation commit identities from Runtime Protocol mutation responses and durable
  completion into semantic Graph observation refreshes. Group those causally proven refreshes under
  their mutation in Devtools while retaining identity when payload capture is disabled.
- 399f7f5: Expose the Entity and Field positions occupied by named Graph Read application Holes so resolvers
  and frontend projections can derive binding semantics from registered schemas.

  Project direct Entity Ref predicate Holes in the Semantic Console as searchable, receiver-authorized
  choices and substitute the selected candidate as a canonical Entity Ref before execution.
  Render Boolean Holes as explicit choices, align every binding in a stable parameter grid, and expose
  available Field descriptions as contextual help.
  Normalize or clear retained bindings when an edited expression changes a Hole's projected control
  type so the visible control and executable request stay consistent.

- f5e085f: Declare stored scalar Field defaults with `field.default`, receiver-generated creation values with
  `field.generated`, and persisted reference requirements with `field.existingRef`. Reflect these
  contracts through graph schemas, materialize receiver-owned values in Entity creation commands, and
  enforce required references across application mutation paths. Model graph-command validation now
  also distinguishes direct proposals from explicit choice options. Entity create, update, and delete
  outcomes can now drive declared post-commit Reactions, allowing structural mutations to retain
  external effects without boilerplate Domain Operations. Intrinsic Entity Reactions may be
  colocated in `entity({ reactions })`, while application-level declarations remain available for
  cross-Entity behavior.

  Relations can now declare structural delete lifecycle with `onDelete: 'cascade'` on `hasMany` and
  `onDelete: 'detach'` on `manyToMany`. The application receiver applies those effects atomically
  when the storage supports transactions and routes their outcomes through the same post-commit
  Reaction machinery. Entity Mutation Command policies may also authorize individual actions after
  canonical request resolution.

- fb78b34: Execute canonical Effect Intents returned by durable Operations before validating and completing
  their Task Run result, enabling typed domain Events to be emitted from committed durable work.
- 9e769f6: Add a provider-neutral Task Storage conformance verifier and independently composable PostgreSQL
  Task Storage with atomic Interaction and Event-wait claims, restart-safe checkpoints, schema SQL,
  and a public `@ontahi/postgres/tasks` entrypoint.
- f67fa6f: Add typed Event declarations, canonical JSON-safe emissions and occurrences, application
  reflection, and a default ephemeral in-memory Event Runtime with headless fan-out and cancellation.
  Typed Operation effects and post-commit Mutation Reactions now use the built-in Event interpreter,
  while raw `emit-event` intents retain their existing effector compatibility path.
- c01cd23: Add durable string-input interactions and let model-proposed Operation applications continue through omitted Entity choices and scalar Hole values without another model call.
- 7c2a6b9: Add application-bound model command composition and an Ollama model provider.
- c275332: Add a graph instruction runtime that derives operation descriptions from declarations, interprets scoped requests, revalidates proposals, and executes through the canonical dispatcher. Expose an optional Express model-command entry point with invocation context propagation and cancellation. Applications supply data scope and argument bindings without declaring domain operations for the chat itself.
- 8ab4218: Add an optional LangGraph Task Runtime for explicit durable Operation steps. Preserve Ontahí Task
  snapshots, Interaction authorization, atomic reply claims, and Runtime Protocol surfaces while
  using an injected LangGraph checkpointer for replay and interrupt/resume.
- fb78b34: Add an explicitly projected live Event subscription capability to Runtime Protocol WebSocket
  sessions, including typed client observation and cancellation on unsubscribe or disconnect.
- b807692: Separate model-command preparation from canonical execution and add a runtime-neutral durable Task
  that checkpoints typed choices and optional effect approvals. Extend the model command protocol
  with a pending run result while reusing `durable.operation` for observation and responses.
- ddec3e7: Allow model-command runtimes to propose canonical Graph Reads, execute them through the configured
  policy-aware dispatcher, and return their actual results. Render the canonical read and semantic
  result together in Devtools Activity.
- 3252d6c: Add the versioned `model.command` Runtime Protocol family for natural-language requests and return
  the canonical Graph Command or Operation invocation with executed results. Forward transport
  cancellation signals through Runtime Protocol dispatchers and render model requests, outcomes, and
  executed actions in Devtools Activity.
- c275332: Allow model interpretation to propose explicitly scoped entity field updates alongside operation invocations. Bind targets to canonical conditional EntityMutationCommands, recheck exposure and target uniqueness after inference, and dispatch through a host-supplied graph command policy boundary.
- c275332: Support a `help` model interpretation rendered as an `answered` command result from operation descriptions without dispatch. Allow bindings to narrow descriptions for restricted exposures, and reauthorize after inference for every outcome.
- c275332: Add provider-neutral model interpretation with per-operation input-schema projections, canonical request validation, and reusable scope revalidation. Interpretation produces a proposal without executing it; providers and data fetching remain host-owned.
- c275332: Accept a validated response language on model command requests and pass it to interpretation instructions. Hosts can format capability help using localized descriptions through the optional formatHelp callback.
- 5668f96: Add independently composable MySQL Task Storage with InnoDB-backed atomic Interaction and Event-wait
  claims, restart-safe checkpoints, schema SQL, conformance evidence, and a public
  `@ontahi/mysql/tasks` entrypoint. Add Core adapter-author helpers for the provider-neutral Task
  Storage facade and patch semantics shared by durable storage implementations.
- 96d8092: Expose the bounded experimental Graph Read application contract, let both Semantic Console
  dialects author named predicate Holes, and project those Holes as schema-validated Devtools inputs
  before dispatching the unchanged canonical Graph Read request.
- 5b13c9a: Persist explicit Task execution checkpoints so registered named-step Operations can resume pending
  interactions in a new in-process runtime. Store checkpoints in the Supabase task adapter and keep
  the private execution state out of public Task snapshots.
- 6d3a494: Add provider-neutral durable Event delivery contracts and a PostgreSQL Event Runtime with retained
  occurrences, stable correlated subscriptions, leased claims, acknowledgement, retry, cancellation,
  and an adapter conformance verifier.
- eebeeec: Refresh active Runtime Protocol Graph Read observations after possibly overlapping committed
  Commands and Operations. Reevaluation reapplies the subscriber's authority, coalesces slow-consumer
  work, preserves native storage observation, and deduplicates equal snapshots.
- e114d60: Reflect policy-authorized Entity mutation affordances once in Core and project them through Model
  Support and Runtime Protocol discovery. Devtools Console completion and diagnostics now use the
  published writable Fields, identity, conditions, Selection operators, and Field presence semantics
  without treating discovery as execution authorization.
- d1d3f36: Discover policy-registered direct, many-to-many, and ordered Relationship Commands through Runtime
  Protocol. The semantic Console now lowers explicit attach, detach, and move placements to canonical
  Graph Command bodies, and Devtools keeps those authoring affordances scoped to its live transport
  context.
- 82d155a: Transport policy-scoped Entity Selection updates and deletes through Graph Command protocol v3.
  Support the mutations in both Semantic Console dialects, advertise their permissions separately
  from exact Ref mutations, and reconcile every returned Entity mutation fact in Devtools.
- 6b3f847: Add durable, correlated Event waits to native Task executions. Task snapshots now describe their
  typed waiting reason, retained Event deliveries resume a persisted continuation once across runtime
  recreation, and waits can time out or be cancelled without deleting the occurrence. Supabase Task
  storage implements the corresponding atomic wait claim and cancellation transitions.

  Durable Event waits are currently supported only by the native Task Runtime. LangGraph fails
  explicitly when it encounters this transition until it can provide equivalent durable semantics,
  instead of incorrectly treating the wait as an ordinary continuation.

- 27d5253: Add opt-in Runtime Protocol metadata for committed semantic mutations from Graph Commands,
  Operations, and terminal durable Operations. Hosts must explicitly project metadata for the
  caller's authority, while receivers that do not advertise the capability keep the previous
  response shape.

  Durable Task execution now owns an isolated mutation journal and persists accumulated execution
  metadata across human-in-the-loop resumes. Supabase Task stores persist this optional metadata in
  an `execution_metadata` JSON column when a Task commits graph mutations.

- a2fb2b5: Add a policy-aware HTTP ingress boundary for declared Events. Authenticated provider outcomes are
  matched against explicit Event routes, normalized payloads are validated against the registered
  declaration and version, and accepted occurrences retain provider, external event, delivery, and
  receipt provenance without copying authentication secrets.

  Event ingress now drives correlated durable Task waits through the same Event Runtime contract.
  Runtimes that advertise no deduplication continue to create distinct occurrences for repeated
  provider deliveries while preserving the stable external delivery identity as provenance.

  Devtools Event details summarize external ingress provenance alongside Operation and mutation
  causation.

- 848b50d: Add experimental typed choice interactions to durable Operation runs and carry inspection and
  responses through the existing Runtime Protocol.
- 24d99ef: Derive durable Operation input interactions from their existing schemas and preserve string,
  number, Boolean, enum/literal, and nullable values through validation and substitution. Render the
  same neutral descriptors as typed controls in Devtools, including explicit null selection.
- 9904cff: Resolve Model Support entity-match bindings for Graph Read and Operation applications through
  registered display metadata and authorized Graph Read policies without requiring applications to
  assemble candidate lists manually. Preserve typed Model Interpretation failures across the durable
  Model Command Task boundary so transports can return actionable protocol errors.
  Represent started durable Operations explicitly so clients can observe their completion before
  refreshing affected graph data.

### Patch Changes

- b862f5b: Accept one application Runtime Protocol policy collection and add a high-level Express host with
  same-origin WebSocket authorization and explicit lifecycle management.
- 31b5311: Capture applied Graph Commands in a transaction-aware Unit of Work mutation journal that publishes
  child effects only after commit.
- 03c1af6: Add an experimental explicit Task execution machine whose JSON-safe states advance through named
  steps, pending Interactions, and typed completion without suspending the Task function.
  Vercel Workflow tasks now reject this execution mode explicitly until that adapter supports it.
- 7d002a0: Compose application Runtime Protocol families, policies, and observers once in a transport-neutral
  receiver that can be projected through HTTP, WebSocket, and Next.js adapters.
- 2305a9d: Add conservative semantic matching between committed Graph Commands and canonical Graph Reads.
- c275332: Allow operation bindings and graph-command exposures to return an unresolved reason from `validate` when a proposed request cannot be resolved. Their `message` callbacks describe successful execution results.
- f552bed: Prefer declared operations over lower-level graph commands in model context and output contracts, and give interpreters one bounded repair attempt when a structurally valid proposal fails scoped runtime validation.
- 5ea8abd: Organize model runtime internals by command, read, application, and provider responsibility while
  preserving the public server API.
- f552bed: Cancel active Runtime Protocol observations before finalizing their iterators so disconnecting a client cannot block the host runtime.
- 67fc06a: Add explicit semantic mutation declarations and bounded conservative widening to the Unit of Work
  mutation journal.
- 8ff883f: Keep explicit in-process Task executions bound to the execution definition selected when the run
  starts.
- 072ad16: Preserve authenticated principals as durable Operation actors, let in-process interactions resume across later asynchronous effects, and record defects as terminal Task failures.

## 1.0.0-alpha.12

### Minor Changes

- 14026dd: Add a capability-validating, inspectable Runtime Transport router and let Devtools derive its own
  generic transport Settings from that runtime. Use the Ontahí ceibo mark for the launcher, project
  Operation inputs and returned values without Runtime Protocol wrappers in Visual detail, and present
  the panel as a full-width, vertically resizable bottom drawer.
- 6770db7: Register Entity variants on base Graph Read policies and discover them as Console roots in both
  TS and declarative dialects. The receiver enforces classification outside caller predicates and
  inherits base authorization, limits and canonical identity. Console metadata discovery provides
  shared root, Field, narrowed enum and named-factory autocomplete before any data query, with
  ordering permissions and catalog invalidation scoped to the active transport and identity.
- 6770db7: Declare classified contextual Selection targets with `self.nodes.as(Part)` and compose read-only
  paths such as `Book.parts.chapters`. Generated clients preserve narrowed types and portable
  contracts. Both Console dialects discover and autocomplete the final target, using its ordering
  permissions. Graph Read v2 enforces registered classification and base authority scopes at every
  nested source and final target without changing canonical identity or granting extra permissions.
- 40b6e3c: Add opt-in Graph Read v2 request/response support for contextual Selection membership. Receivers
  must enable relationSelections and grant each outgoing selectionRelations hop separately from
  View/include permissions. Each source and final target uses its own policy scope, outside caller
  boolean expressions. Discovery advertises advisory v2 capability and outgoing grants.

  Keep v1 serialization, default low-level receivers and graph observation closed to
  relation-image requests. Commands remain unsupported; Console navigation uses this same authority boundary.

- 40b6e3c: Connect contextual Selection reads through application storage and remote clients. In-memory and
  PostgreSQL storage declare graphReadCapabilities.relationSelections, which enables application
  Graph Read v2 receivers while retaining explicit per-hop policy grants.

  Remote and React graph clients discover the target's v2 capability before each contextual read,
  using the same transport options for metadata and execution. Ordinary reads stay v1 with no
  extra requests; missing capabilities and read denials never fall back to v1 or prefetch IDs.

  Custom RemoteGraphReadTransport implementations now accept GraphReadFamilyRequest (metadata and
  v1/v2 reads); narrow by kind before reading mode or selection. Contextual observation remains
  unsupported pending source-change invalidation.

- 40b6e3c: Add experimental deferred relation-image membership, Selection.through and parameterless contextual
  Selection factories. Selection schemas validate source paths against explicit receiver-owned model
  definitions, and in-memory reads evaluate composed navigation before final read shaping. Commands
  and graph read protocol v1 explicitly reject this membership. PostgreSQL/MySQL and Supabase support
  contextual reads within their documented provider limits. Entities can declare contextual selections with
  `selections: ({ self }) => ({ parts: self.contentNodes.where(node => node.type.eq('part')) })`.
  Selection properties preserve deferred membership and target types through composition and runtime
  binding. Discovery exposes copied contracts; codegen compiles supported declarations to portable
  data for generated clients. Both Console dialects author navigation, while remote execution uses
  capability-negotiated Graph Read v2 with per-hop grants. Contextual observation remains deferred.
- 65e6d30: Add native ordered `hasMany` Relations with portable move commands, exact neighborhood conflict
  checks and deltas, natural ordered reads, in-memory and transactional PostgreSQL execution,
  Fetch/WebSocket transport support, React hooks, reflection, and semantic Devtools summaries.
- ced6a65: Add transport-neutral Query observation to runtime-bound reads and an in-memory implementation that
  emits complete current results after successful graph commits. Add a framework-owned TaskRun Entity
  and native in-process Task lifecycle observation backed by that Query capability. Project authorized
  Query observations through Runtime Protocol WebSocket sessions, reconcile pushed snapshots through
  the Graph Client Cache, and let Express hosts install a receiver-owned Graph observer. Adapt native
  TaskRun streams into Durable Protocol progress so WebSocket hosts can push task lifecycle snapshots
  without polling while preserving the existing Durable client API. Preserve public EntityRef input
  inference when a schema-backed durable operation is consumed through React.
- cfca984: Expose opt-in, policy-derived ordering capabilities on successful Graph Reads and use them to
  enable Console result headers. Explain unavailable ordering without sending denied header actions,
  and refresh advisory permissions after transport replacement or policy rejection.
- 740cfd0: Add experimental data-first named Selection factories alongside existing locators. Declare scalar
  input schemas and pure predicate/canonical-identity templates with `withSelectionFactories`, then
  use typed `Entity.by({ factoryName: inputs })` on the definition or its client facade. Preserve
  portable membership, explicit identity, consumer cardinality, and ordinary receiver authorization.
  Expose declaration and original invocation metadata separately from execution ASTs; no fetch,
  external resolver, locator deprecation, or remote Command protocol change is introduced.

  Apply the consumer's one/many contract when normalizing an already constructed Selection input,
  without mutating the caller's Selection. Previously that path preserved the caller's cardinality
  and could bypass an Operation's exact-one mutation requirement.

- 6770db7: Bind classified Selections to the current runtime without adding mutation capabilities. Preserve
  read execution through classified contextual hops, membership composition, ordering, limits and
  terminal read intents. Explicit `toQuery()` lowering retains the base Entity's canonical cache
  identity and existing provider boundaries.
- 740cfd0: Expose named Selection factory contracts in graph discovery: strict input schemas, Selection output
  entity, version, shorthand and pure expansion template. Preserve consumer-owned cardinality.
  Generate typed browser factories from portable withSelectionFactories declarations without server
  imports, and show discovered contracts in Explorer's Entity structure panel. Existing locators
  remain supported. Console authoring consumes these contracts; dynamic Explorer factory invocation
  forms remain deferred.
- 5d9f605: Present cached outputs using semantic read and operation names, selection summaries, and visible identity scopes. Keep complete cache keys in an expandable JSON view. Graph and operation query hooks attach optional descriptive source metadata to output records; this metadata does not confer freshness or change reconciliation policy.
- cfca984: Add the first keyword-free Devtools Console walking skeleton. It reuses the Selection grammar,
  reflection, diagnostics, and CodeMirror assistance inside `Entity.where(...).many()`,
  `Entity.where(...).first()`, and `Entity.where(...).one()`, lowers valid documents to canonical
  Graph Read requests, and executes them through the configured Runtime Transport. Console results
  can be inspected through the same visual projection used by Activity or as JSON. Exact-one
  cardinality mismatches cross the Graph Read protocol as an authority-safe structured rejection
  rather than an opaque availability failure. Boolean and enum literals use the same schema-aware,
  source-backed value controls as the Explorer Selection editor. Omitting `.where(...)` defaults to
  the canonical `all` Selection, so unfiltered reads can use `Entity.many()`, `Entity.first()`, or
  `Entity.one()` directly. `Entity.count()` and `Entity.where(Selection).count()` use the existing
  Graph Read count mode and render its scalar result without applying a row limit or cardinality.
  Many reads accept a source-backed `.limit(nonNegativeInteger)` modifier before their terminal;
  invalid limits and meaningless combinations with `first()`, `one()`, or `count()` are rejected
  before execution.
- 5af84ba: Unify Fetch Operation, Graph Read, Graph Command, and Durable inspection clients behind one Runtime Transport and `/runtime` endpoint by default, with correlated family exchanges and explicit per-family legacy endpoint compatibility.
- 96629f2: Add a versioned WebSocket Runtime Protocol session, a multiplexed browser Runtime Transport with
  pushed Durable Operation progress, and an Express server projection with receiver-owned session
  context and host-controlled upgrade authorization. Schema-backed Operation inputs are made
  portable before either Fetch or WebSocket Runtime Protocol transmission.

### Patch Changes

- d293ff1: Bind Ref operation shortcuts to the matching schema-native `ref` or `existingRef` input participant,
  including named Values and optional/nullable fields. Preserve legacy locator inputs and explicit
  input adapters; reject ambiguous same-Entity receivers with guidance to invoke the Operation explicitly.
- 6770db7: Allow contextual factories to target variants declared before their base entity is enriched with
  relations or contextual selections. Preserve narrowed destination types while still requiring the
  exact same base object at runtime, so root and nested classified navigation compose without casts.
- 6770db7: Support experimental `graphSchema.existingRef(Variant)` Operation inputs using canonical base
  Refs. The receiver checks the resolved record's classification, identity and base schema before
  entering the Operation body, including custom resolvers. Reflect the variant contract separately
  from base identity in schema descriptors and JSON Schema. Stored variant Reference Fields remain
  unsupported.
- 6770db7: Release idle remote Graph observation subscriptions by aborting their lifetime signal before
  waiting for iterator closure. Forward cancellation through the React Runtime Transport bridge
  without changing caller options or other subscriptions. Verify classified membership changes,
  shared canonical cache identity and host-driven React query invalidation across real provider reads.
- d293ff1: Preserve discriminated union result types in configured `operation.invoke` and `operation.runRaw` calls when the declared output schema differs structurally from the implementation result. Infer the execution result from the operation runner rather than intersecting it with hook and schema positions, which could incorrectly produce `never`.
- a8e1dbc: Reopen Console completion after accepting ordering and predicate clauses so their Fields appear
  without another keystroke. Discover receiver-owned ordering permissions through a metadata-only
  graph.read request before executing data, with loading/error feedback and retry. Share that policy
  snapshot between completion, source-backed field/direction dropdowns in both dialects, and result
  headers. Preserve keyboard editing and undo, and invalidate stale metadata when Entity, transport,
  graph.read routing, or host-provided ExecutionIdentity changes. Identity changes clear prior Console
  results and cancel pending reads without discarding the draft or undo history. Support discovery through Runtime Protocol and standalone Express
  and Next.js Graph Read handlers; ordinary reads and observations retain their existing contracts.
- cfca984: Preserve Console member names as contextual identifiers in Selection fields and Entity names.
  Report structured cardinality mismatches for implicit get cardinality. Simplify Console analysis
  and result rendering while retaining source-backed controls and native accessible result status.
- 740cfd0: Support reflected named Selection factories in TS-like and declarative Console reads. Share pure
  schema-validated expansion with Core, complete factory names and inputs, and preserve authored
  invocations during dialect conversion and result-table ordering/limit edits. Intersected factories
  can be combined with a where predicate and the existing read terminals; receiver authorization is unchanged.
- 6770db7: Add experimental fixed-enum Entity variants as local read universes. Compose all/where, declared
  base by factories, canonical references, and explicit contextual narrowing with complement and
  union constrained to the variant. Reads retain the base identity/storage and narrowed row types.
  Companion changes add existingRef Operation inputs, discovery, and Graph Read transport.
  Variant-specific writes remain unsupported.
- 40b6e3c: Validate exact-one Selection membership before read limits, including policy-imposed limits and
  related-root reads. PostgreSQL and MySQL probe for a second match in the same SQL statement;
  Supabase requests an exact count with the rows so server row caps cannot masquerade as uniqueness.
  Supabase exact-one reads fail closed when exact count metadata is unavailable.

  Enforce the same cardinality contract for counts, reject contradictory exact-one reads with
  `limit(0)`, and preserve cardinality diagnostics through Effect-backed read dispatchers. Nullable
  first-result and existence intent, many-result shaping, and atomic mutation semantics are unchanged.

- b81adfe: Add MySQL 8.4/InnoDB storage with exact CRUD results, explicit-target upsert, primary-key updates,
  Entity Mutation deltas, direct/many-to-many/ordered Relationship Commands, transactions, command
  savepoints, and reflected Entity data. Include concurrent constraint tests and a Todo Express
  configuration with persistence verified across host restarts.

  Extract shared mappings, query compilation, and read materialization into @ontahi/sql while
  preserving PostgreSQL's public entrypoints and provider-owned mutation implementation.

  Preserve explicit relation mappings during Core application composition so physical join mappings
  remain available to the storage adapter. Date/time, JSON, large-number conformance, and broader
  schema diagnostics continue separately in Plan 151b.

- cfca984: Explain Graph Read ordering policy rejections with the requested Entity and Field, preserving the
  stable access_denied code and adding optional structured ordering_not_allowed details. Other
  authorization failures remain generic, and no read permissions are broadened.
- d293ff1: Validate schema-native Operation references against declared locators, including composite identities and alternate locators, without applying persisted foreign-key restrictions. Keep single-field storage identity checks unchanged for `field.ref`.
- 6770db7: Expose graph-native Operation input descriptors in graph discovery. Project static classified
  existingRef inputs to browser-safe schemas while preserving base Ref identity and the classification
  requirement, including imported variants and optional/nullable fields. Do not emit server resolvers.
  Diagnose missing generated base schemas and unsupported declaration shapes. Preserve shorthand
  Operation input declarations instead of silently omitting them from generated clients.
- 6770db7: Reject unsupported nested classified Operation participants during code generation, matching the
  runtime's direct object/Value field contract (including optional/nullable wrappers).

  Require a declared canonical base identity for existingRef variant targets. Validate the complete
  identity locator before resolution, including composite identities; alternate or incomplete
  locators report invalid input instead of a misleading entity-not-found failure.

- 8e627d2: Harden WebSocket Runtime sessions by bounding completed request identity retention, releasing
  observation and socket resources deterministically, reporting handshake send failures, and making
  Express upgrade-boundary ownership explicit.

## 1.0.0-alpha.11

## 1.0.0-alpha.10

### Minor Changes

- a389b29: Add explicit Operation receiver metadata and project only receiver-bound operations onto Entity
  table rows and instance windows. A row exposes its sole action directly and uses the compact action
  menu when several operations bind to that instance, while relation creation remains contextual and
  preserves bound inputs, destructive confirmation, and refresh after execution.
- 36f16e8: Allow scalar Entity fields to declare a reusable semantic value type with `field.named`. Reflected
  Entity data and operation schemas preserve that type so Explorer controls can be selected from the
  domain model instead of field-name conventions. The Todo example now declares `Color` this way,
  and Explorer renders it with a color picker while simplifying required one-Entity selections.

## 1.0.0-alpha.9

### Minor Changes

- 82654bc: Add `application.graph.read(...)` as the typed headless host boundary for plain Queries, Views,
  `first`, `one`, `count`, and `exists`. Reads automatically enter the server execution context and
  pin the storage runtime configured by that exact application while preserving View parameters and
  provider read options.
- 0544f8b: Add typed `if` conditions to exact Ref-targeted Entity update/delete Commands. In-memory,
  PostgreSQL, Supabase, and remote execution apply identity and authorized equality conditions in one
  atomic mutation, return one authority-safe rejection when it does not apply, and use a fail-closed
  wire version so older servers cannot silently execute an unconditional mutation.
- 2ed9511: Add `graphSchema.existingRef(Entity)` for immediate Domain Operation inputs. Callers keep sending
  portable Refs, while the authorized UnitOfWork materializes typed participants before the body,
  preserves their original `.ref` identity, reports conventional missing-Entity failures, and
  reflects the requirement through JSON Schema, generated clients, and Explorer.

  Domain Operation bodies may also use `Effect.fn(function* (...) { ... })` or direct `*run(...)`
  Effect generators. The direct form keeps contextual input typing and follows the ordinary Effect
  execution path for contracts, UnitOfWork, atomicity, failures, and defects.

- 926919d: Add virtual read-only derived Fields backed by portable Model Expressions. Codegen compiles natural
  Field and Relation expressions, Core reflects and evaluates exact dependencies in memory,
  PostgreSQL lowers the same IR to authorized graph reads, and Explorer presents derived metadata and
  runtime values without exposing assignment.
- a5d07f1: Add typed exact Entity mutation authoring to generated client facades through `Entity.create(...)`
  and Ref-bound `update(...)` / `delete()`, with runtime-bound `.run()` execution while portable
  Commands and Refs remain data-only. Exact update/delete deltas retain the requested Ref and reject
  a response for another instance of the same Entity.
- 71b3d4d: Add named portable Domain Operation input conditions backed by canonical Model Expression IR.
  Codegen compiles natural Ref-identity expressions without executing callbacks, emits one condition
  registry shared by server and generated clients, and reports unsupported syntax at its source.
  Core evaluates conditions authoritatively before the body and exposes tri-state advisory
  evaluation, dependencies, conventional rejection, reflection, and an explicit runtime-only
  builder. Explorer presents reflected condition names.

  Callback-valued top-level `contracts.pre` and `contracts.post` are removed during the alpha. Move
  arbitrary server-only checks to `contract({ pre, post })` in `concerns`; top-level
  `contracts.pre` now accepts named portable conditions.

- 015893f: Keep schema-only Entities in generated clients and add reflected Entity creation to the Explorer.

  Expose forward and inverse related-instance reads, counts, and drill-downs through in-memory and
  PostgreSQL storage, the Ontahi application runtime, Express, and the default React fetch client.
  Make the in-memory Data Graph runtime transactional so atomic Operations have the same local
  execution contract as transactional adapters.

- 31878c3: Bridge portable identity-scoped Entity Mutation Commands through a versioned default-deny remote
  boundary. Create, exact update, and exact delete now execute through PostgreSQL and Fetch with
  server-owned schema validation, explicit per-action mutation/result Field allowlists, exact deltas,
  and structured cardinality rejections.
- caf7b08: Add a transport-neutral Runtime Protocol dispatcher that validates and routes Operation, Graph
  Read, and Graph Command envelopes while preserving family semantics and receiver-owned context.
- 5a9246f: Add the first transport-independent Ontahí Runtime Protocol envelope and typed family registry,
  with fail-closed adapters for the existing versioned Graph Read and Graph Command request bodies.
- 8def4c1: Add a transport-neutral Runtime Transport with asynchronous Durable Operation observation. The
  Fetch implementation sends versioned `durable.operation.inspect` requests and owns polling and
  abort behavior, React hooks consume snapshots without selecting a delivery strategy, and Express
  can project an explicitly configured Runtime Protocol dispatcher at one host-owned path.
- 2242b00: Add portable `relationConstraint.countAtMost(...)` metadata and prospective in-memory enforcement
  for direct to-many Relations. PostgreSQL now serializes competing additions on the destination
  endpoint before evaluating the aggregate from a fresh transaction snapshot, while Supabase fails
  closed until its RPC can provide the same authority-serialized guarantee.
- ea87f14: Add reflected atomic Domain Operations with `operation.atomic(...)`. Core derives the Data Graph
  atomicity requirement, the server runner owns the complete transaction boundary, generated clients
  preserve the contract, and React/Explorer report whether the current runtime can execute locally,
  bridge to an authority, or cannot satisfy the requirement.
- 58fcaae: Add a versioned Durable Operation observation protocol with portable inspect requests, normalized
  Task snapshots, family errors, registry support, and common Runtime Protocol dispatch.
- 3a3119b: Add the versioned `operation` Runtime Protocol family for portable invocation and permission
  requests, plus the canonical registry tuple shared with Graph Read and Graph Command.

## 1.0.0-alpha.8

### Major Changes

- fd725a2: Return explicit applied or not-applied Relationship Command results, add conditional
  `onMismatch: 'skip'`, and preserve structured precondition and constraint diagnostics through
  direct providers and the remote Express/Fetch bridge.

  This replaces the raw `RelationshipDelta` previously returned by provider, remote, and React graph
  executors. Those consumers must first check `result.status`; applied commands expose the exact
  delta through `result.delta`, while `not-applied` commands expose a diagnostic and have no delta.
  Application-bound callers must likewise narrow `result.status` before reading
  `result.outcome.delta` or `result.reactions`. Existing callers that intentionally retain
  failure-on-mismatch behavior can omit `onMismatch` or use `onMismatch: 'fail'`.

### Minor Changes

- aa8659c: Define an optional compositional Data Graph transaction capability and implement it for PostgreSQL
  with one checked-out connection, typed callback failures, and real commit/rollback behavior.
- 213f4ec: Add declarative application-registered Relationship Reactions, typed matcher and intent factories,
  observable applied outcomes, and transaction-aware post-commit interpretation for bound commands.
- 2d526f3: Reflect semantic Relation descriptors, render portable Entity references as navigable identity, and
  support read-only related-instance panels through a host-provided Query-backed reader. Schema
  reflection also exposes undeclared inverse endpoints as non-executable, read-only topology.
- 0ad7a06: Enforce portable source and target participant constraints atomically across Selection-valued
  many-to-many Relationship Commands.
- 4dd7be4: Add server UnitOfWork scopes, contextual Data Graph transactions, and runtime-bound Relationship
  Command `.run()` execution while preserving portable command serialization.
- 0247a29: Add conditional to-one Relation assignment with portable expected-current target preconditions.
- 3165893: Make top-level Domain Operation Ref inputs schema-native: declare `field.ref(Entity)` once, use the
  Ref directly with `resolve()`, `invalidate()`, and `refresh()` in server implementations, preserve
  portable Refs across the client bridge, and derive Explorer Ref controls from reflected schema.

  Remove the transitional authored `inputRefs` Domain Operation contract and legacy scalar lowering.

  Migration: replace declarations such as `inputRefs: { book: app.graph.refInput(Book) }` plus
  `run: ({ refs }) => refs.book.resolve()` with a single schema field
  `input: graphSchema.object({ book: field.ref(Book) })` and access it directly as
  `run: ({ book }) => book.resolve()`. Bridge and client-cache `queryRef('book')`/`cacheRef('book')`
  now require `input.book` to be a portable Entity Ref; scalar substitutes such as `bookId` or
  `bookSlug` are no longer lowered or accepted as Ref identity.

- f3f292c: Add typed factories for portable Relation source/target participant constraints, stable rejection
  descriptors, static reflection, and authoritative in-memory Relationship Command enforcement.
- ca98ccd: Execute direct Relationship Commands through an atomic invoker-rights Supabase RPC, and resolve
  constrained inverse `hasMany` Relations from a unique target `belongsTo` field when `via` is omitted.
- f579e0f: Resolve direct Relation constraints against canonical participants and enforce portable
  source/target eligibility atomically across PostgreSQL and Supabase direct and many-to-many
  Relationship Commands, preserving structured rejection descriptors without partial edge changes.
- 302e4d3: Add operation-scoped UnitOfWork Ref resolution reuse and explicit invalidation, including
  transparent memoization for authorized Data Graph input Ref Queries.

## 0.1.0-alpha.7

### Minor Changes

- 9f5aff6: Author structural Relationship Commands directly from typed Entity Refs with cardinality-specific
  relation methods such as `student.course.assign(course)` and `course.students.add(student)`.

## 0.1.0-alpha.6

### Minor Changes

- 221c150: Add a versioned JSON protocol for Relationship Commands with server-owned topology and Ref
  validation.
- 221c150: Add canonical Relationship Commands and in-memory applied deltas, and validate required fields
  during generic Entity construction.
- 221c150: Add direct and remote runtime routing for canonical Relationship Commands.
- 5e4217d: Bind generated client Entity facades to direct or Fetch-backed runtimes for fluent Query execution
  outside React hooks while preserving their portable Views, Refs, and Domain Operations.
- 221c150: Add a default-deny Relationship Command policy and transport-neutral dispatcher.
- 221c150: Add transport-neutral Applied Mutation Outcomes and bounded post-commit Relationship Reactions with
  explicit causal identity, delivery policy, durable acceptance, and failure evidence.

  Add exact Entity create, update, and delete intents with applied deltas and in-memory execution.

  Add direct many-to-many Relations with Selection-valued endpoints, exact Cartesian deltas,
  default-deny dispatch, and direct or remote in-process execution.

## 0.1.0-alpha.5

### Minor Changes

- d48cab0: Add portable generated-client Query entry points, explicit read intents, shared execution identity,
  canonical identity-scoped React query keys, a conventional Fetch graph client, and bound
  first-class Operation invocation hooks.
- 7b4c9dc: Add a transport-neutral remote data graph runtime that executes `get`, `run`, and `count` through
  the versioned read protocol while keeping authority and credentials outside the graph request.
  Preserve structured protocol, response, transport, and unsupported-capability failures so remote
  Commands and streams remain explicitly unavailable until their protocols are implemented.
- b8765da: Expose a versioned JSON-safe data graph read request that preserves Selection, View, ordering,
  limit, cardinality, and read mode and can be rebuilt against server-owned Entity definitions. Add
  a transport-neutral, default-deny dispatcher with recursive field, filter, ordering, relation,
  cardinality, limit, and authority-scope policy enforcement. Export canonical object and JSON value
  helpers used by protocol boundaries.
- 48278b4: Add a Fetch-backed React graph-read executor, preserve typed Effect failures across the browser
  Promise boundary, and let Express applications expose policy-scoped reads from their configured
  application storage and invocation context without constructing a dispatcher manually.

### Patch Changes

- 21a8693: Expose recursive caller-owned View authoring directly from generated client Entity facades.

## 0.1.0-alpha.4

### Minor Changes

- 74dac66: Add recursive, typed entity Views with a finite JSON-safe AST that preserves relation identity,
  direction, target, cardinality, and nullability.
- be2af8f: Allow recursive entity Views to project Queries and local Selections with `.as(view)`.
- d46a878: Add final Query inspection for projectable Operations and validate reflected View relation metadata.
- 9cfa0bc: Carry recursive Views through projectable Operation invocations and expose typed `.as(view)`
  results to React Operation queries.
- 8321558: Add lazy projectable calls for Operations that return semantic entity Selections.

## 0.1.0-alpha.3

### Minor Changes

- 04b573a: Add opt-in, JSON-safe internal operation error causes for development diagnostics while keeping
  transported failures sanitized by default. Preserve transported operation failures as serializable
  React error causes.

## 0.1.0-alpha.2

### Patch Changes

- dfd0ddc: Resolve reference-field includes from semantic identity metadata so in-memory data graphs do not
  require physical storage mappings.

## 0.1.0-alpha.1

### Minor Changes

- 451eda5: Add a provider-neutral authentication Principal, invocation-scoped auth APIs and requirements, and
  Express and Next.js request hooks for supplying invocation context without coupling Ontahi to an
  identity provider.
