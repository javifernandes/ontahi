# @ontahi/devtools

## 1.0.0-alpha.36

### Minor Changes

- f21fc47: Infer singleton topology targets and graph storage bindings, and display connected runtimes with their shared storage in Devtools.
- f2e6dcf: Display authorized Operation placement evidence in Activity when diagnostics requests it.
- 17d91be: Reflect authorized storage nodes and graph persistence bindings in runtime topology snapshots and Devtools.
- 2673160: Include known client connections in authorized topology snapshots and render a selectable connection diagram in Devtools.
- 612c0a8: Add an authorized, read-only Runtime Protocol topology query and an opt-in Topology view in Devtools.

### Patch Changes

- 5b88ef2: Style the Console dialect control and keep Run and Observe together when the composer narrows.
- 233416a: Add a read-only Runtime Protocol activity snapshot and optional Devtools display for immediate
  Operations tracked by a shared runtime.
- Updated dependencies [344eb30]
- Updated dependencies [cc665b8]
- Updated dependencies [344eb30]
- Updated dependencies [61fc32a]
- Updated dependencies [344eb30]
- Updated dependencies [344eb30]
- Updated dependencies [c91f340]
- Updated dependencies [33ea801]
- Updated dependencies [f21fc47]
- Updated dependencies [2673160]
- Updated dependencies [c481cae]
- Updated dependencies [09c53b6]
- Updated dependencies [bfbf1c0]
- Updated dependencies [108a313]
- Updated dependencies [108a313]
- Updated dependencies [108a313]
- Updated dependencies [108a313]
- Updated dependencies [4a076a5]
- Updated dependencies [2042d07]
- Updated dependencies [108a313]
- Updated dependencies [f2e6dcf]
- Updated dependencies [33ea801]
- Updated dependencies [17d91be]
- Updated dependencies [2673160]
- Updated dependencies [612c0a8]
- Updated dependencies [233416a]
- Updated dependencies [c708828]
  - @ontahi/core@1.0.0-alpha.36
  - @ontahi/language@1.0.0-alpha.36
  - @ontahi/react@1.0.0-alpha.36
  - @ontahi/language-codemirror@1.0.0-alpha.36

## 1.0.0-alpha.35

### Patch Changes

- 83ea68d: Support chained ordered relationship moves in TS Console and suggest member and anchor references by display label within the selected relation.

  Resolve JSON locator fields by value in memory.

- Updated dependencies [83ea68d]
- Updated dependencies [3d5b932]
- Updated dependencies [dd28a5a]
  - @ontahi/language@1.0.0-alpha.35
  - @ontahi/core@1.0.0-alpha.35
  - @ontahi/language-codemirror@1.0.0-alpha.35
  - @ontahi/react@1.0.0-alpha.35

## 1.0.0-alpha.34

### Patch Changes

- 423dd5d: Complete writable fields in TS mutation payloads and report empty updates at the patch.
  In Console, Tab accepts a completion or indents, and Escape followed by Tab moves focus out.
- 423dd5d: Use the Variants choice menu for runtime transport routes, including keyboard navigation and
  disabled options for unsupported transports.
- Updated dependencies [b9505a0]
- Updated dependencies [b6acae4]
- Updated dependencies [b6acae4]
- Updated dependencies [8849e39]
- Updated dependencies [423dd5d]
  - @ontahi/core@1.0.0-alpha.34
  - @ontahi/language@1.0.0-alpha.34
  - @ontahi/language-codemirror@1.0.0-alpha.34
  - @ontahi/react@1.0.0-alpha.34

## 1.0.0-alpha.33

### Patch Changes

- 93d5840: Expose an optional, host-projected context variant catalog through Runtime Protocol. Discover the
  catalog in a dedicated DevTools Settings section and share local overrides through the client
  transport session.
- Updated dependencies [705ff50]
- Updated dependencies [f5c2221]
- Updated dependencies [93d5840]
- Updated dependencies [29d3272]
  - @ontahi/core@1.0.0-alpha.33
  - @ontahi/language@1.0.0-alpha.33
  - @ontahi/react@1.0.0-alpha.33
  - @ontahi/language-codemirror@1.0.0-alpha.33

## 1.0.0-alpha.32

### Minor Changes

- 49fd26a: Let hosts project incremental text from durable operation updates into diagnostics. Activity
  shows each captured fragment alongside its update, with a control to hide the text.

### Patch Changes

- eba4219: Stretch the Activity request and response panels to fill the available height, and add spacing
  between durable resource usage and the progress tabs.
- Updated dependencies [5c713e3]
- Updated dependencies [1d68aa7]
- Updated dependencies [3257ca3]
- Updated dependencies [f3591d2]
  - @ontahi/core@1.0.0-alpha.32
  - @ontahi/language@1.0.0-alpha.32
  - @ontahi/react@1.0.0-alpha.32
  - @ontahi/language-codemirror@1.0.0-alpha.32

## 1.0.0-alpha.31

### Minor Changes

- 828167b: Allow host applications to render their own controls in the Devtools Settings view.
- f12e263: Allow durable operation progress to carry resource usage summaries. Show the latest
  summary on the operation run in Devtools, including reported input and output tokens.

### Patch Changes

- 5d2808c: Suggest existing entities by display name while filling operation reference locators in Console.
- Updated dependencies [5d2808c]
- Updated dependencies [f12e263]
  - @ontahi/language@1.0.0-alpha.31
  - @ontahi/language-codemirror@1.0.0-alpha.31
  - @ontahi/core@1.0.0-alpha.31
  - @ontahi/react@1.0.0-alpha.31

## 1.0.0-alpha.30

### Patch Changes

- @ontahi/core@1.0.0-alpha.30
  - @ontahi/language@1.0.0-alpha.30
  - @ontahi/language-codemirror@1.0.0-alpha.30
  - @ontahi/react@1.0.0-alpha.30

## 1.0.0-alpha.29

### Patch Changes

- Updated dependencies [51e2178]
- Updated dependencies [2320402]
- Updated dependencies [1c4801c]
- Updated dependencies [5a4c187]
- Updated dependencies [299d0e2]
- Updated dependencies [e177728]
- Updated dependencies [9db4e3f]
  - @ontahi/core@1.0.0-alpha.29
  - @ontahi/language@1.0.0-alpha.29
  - @ontahi/react@1.0.0-alpha.29
  - @ontahi/language-codemirror@1.0.0-alpha.29

## 1.0.0-alpha.28

### Patch Changes

- Updated dependencies [3f8b320]
- Updated dependencies [1791748]
  - @ontahi/core@1.0.0-alpha.28
  - @ontahi/language@1.0.0-alpha.28
  - @ontahi/react@1.0.0-alpha.28
  - @ontahi/language-codemirror@1.0.0-alpha.28

## 1.0.0-alpha.27

### Patch Changes

- Updated dependencies [bee2bb8]
- Updated dependencies [b3f3cd2]
- Updated dependencies [1703d64]
- Updated dependencies [3400963]
- Updated dependencies [e413691]
- Updated dependencies [a480842]
  - @ontahi/core@1.0.0-alpha.27
  - @ontahi/language@1.0.0-alpha.27
  - @ontahi/react@1.0.0-alpha.27
  - @ontahi/language-codemirror@1.0.0-alpha.27

## 1.0.0-alpha.26

### Patch Changes

- Updated dependencies [9759e4c]
- Updated dependencies [2f681d3]
  - @ontahi/core@1.0.0-alpha.26
  - @ontahi/language@1.0.0-alpha.26
  - @ontahi/react@1.0.0-alpha.26
  - @ontahi/language-codemirror@1.0.0-alpha.26

## 1.0.0-alpha.25

### Patch Changes

- @ontahi/core@1.0.0-alpha.25
  - @ontahi/language@1.0.0-alpha.25
  - @ontahi/language-codemirror@1.0.0-alpha.25
  - @ontahi/react@1.0.0-alpha.25

## 1.0.0-alpha.24

### Patch Changes

- @ontahi/core@1.0.0-alpha.24
  - @ontahi/language@1.0.0-alpha.24
  - @ontahi/language-codemirror@1.0.0-alpha.24
  - @ontahi/react@1.0.0-alpha.24

## 1.0.0-alpha.23

### Patch Changes

- @ontahi/core@1.0.0-alpha.23
  - @ontahi/language@1.0.0-alpha.23
  - @ontahi/language-codemirror@1.0.0-alpha.23
  - @ontahi/react@1.0.0-alpha.23

## 1.0.0-alpha.22

### Patch Changes

- Updated dependencies [43d823c]
- Updated dependencies [93b700e]
- Updated dependencies [74a238e]
- Updated dependencies [97f7a68]
- Updated dependencies [4dcd21f]
  - @ontahi/core@1.0.0-alpha.22
  - @ontahi/react@1.0.0-alpha.22
  - @ontahi/language@1.0.0-alpha.22
  - @ontahi/language-codemirror@1.0.0-alpha.22

## 1.0.0-alpha.21

### Patch Changes

- Updated dependencies [1cdbb9d]
- Updated dependencies [3935ac7]
- Updated dependencies [07a8020]
- Updated dependencies [8732f87]
- Updated dependencies [9738064]
- Updated dependencies [dd89e5e]
- Updated dependencies [83a145e]
  - @ontahi/core@1.0.0-alpha.21
  - @ontahi/language@1.0.0-alpha.21
  - @ontahi/react@1.0.0-alpha.21
  - @ontahi/language-codemirror@1.0.0-alpha.21

## 1.0.0-alpha.20

### Patch Changes

- Updated dependencies [4541444]
- Updated dependencies [70cba55]
- Updated dependencies [ce12994]
  - @ontahi/core@1.0.0-alpha.20
  - @ontahi/react@1.0.0-alpha.20
  - @ontahi/language@1.0.0-alpha.20
  - @ontahi/language-codemirror@1.0.0-alpha.20

## 1.0.0-alpha.19

### Minor Changes

- 3029e2d: Add governed non-model service attempts with per-resource admission limits, semantic attribution,
  safe Resource evidence, and opaque host-owned HTTP configuration. Model and service evidence share
  one discriminated attempt ledger while preserving model-specific metering.
  The released model-command v1 response keeps its existing model-only evidence shape while operation
  responses expose the generalized resource ledger.

  Display governed service attempts and summaries in Devtools without exposing service credentials or
  request payloads.

### Patch Changes

- Updated dependencies [246da5d]
- Updated dependencies [cc8e4e1]
- Updated dependencies [aa538e7]
- Updated dependencies [3029e2d]
  - @ontahi/core@1.0.0-alpha.19
  - @ontahi/language@1.0.0-alpha.19
  - @ontahi/react@1.0.0-alpha.19
  - @ontahi/language-codemirror@1.0.0-alpha.19

## 1.0.0-alpha.18

### Minor Changes

- e91ded6: Identify every immediate Operation execution attempt and link model Resource debug evidence to its containing Operation attempt.
- 823e87f: Count admitted model attempts independently from provider usage reports, preserve failed attempts
  across retries, and expose incomplete attempt accounting through Resource Evidence and Devtools.

### Patch Changes

- Updated dependencies [e91ded6]
- Updated dependencies [084241d]
- Updated dependencies [a3c8aa9]
- Updated dependencies [306641f]
- Updated dependencies [471f2c0]
- Updated dependencies [823e87f]
- Updated dependencies [4fa75fe]
  - @ontahi/core@1.0.0-alpha.18
  - @ontahi/language@1.0.0-alpha.18
  - @ontahi/react@1.0.0-alpha.18
  - @ontahi/language-codemirror@1.0.0-alpha.18

## 1.0.0-alpha.17

### Patch Changes

- Updated dependencies [0f5b417]
- Updated dependencies [59bb878]
- Updated dependencies [dd8cba4]
- Updated dependencies [0454782]
  - @ontahi/core@1.0.0-alpha.17
  - @ontahi/language@1.0.0-alpha.17
  - @ontahi/react@1.0.0-alpha.17
  - @ontahi/language-codemirror@1.0.0-alpha.17

## 1.0.0-alpha.16

### Minor Changes

- 7eac013: Add invocation-scoped model Resource limits, preflight attempt admission, provider generation
  ceilings, typed exhaustion, usage evidence, and Devtools visibility.
- 35f8e2d: Add host-controlled Resource evidence disclosure for model commands and model-backed Operations,
  with safe defaults plus shared summary and debug Devtools projections.
- 1ad6d42: Add runtime-owned semantic execution correlation, receiver-admitted origin provenance, model
  Resource-attempt attribution, and Devtools rendering for model usage.

### Patch Changes

- Updated dependencies [ec78c01]
- Updated dependencies [7eac013]
- Updated dependencies [35f8e2d]
- Updated dependencies [1ad6d42]
  - @ontahi/core@1.0.0-alpha.16
  - @ontahi/language@1.0.0-alpha.16
  - @ontahi/react@1.0.0-alpha.16
  - @ontahi/language-codemirror@1.0.0-alpha.16

## 1.0.0-alpha.15

### Minor Changes

- d87afb3: Expose provider-neutral model resource usage from OpenAI, Anthropic, DeepSeek, and Ollama, preserve
  every model attempt on Model Command results, and present token and duration measurements in
  Devtools. Model-backed Operations can observe the same usage through an optional reporting port.

### Patch Changes

- Updated dependencies [471e2e4]
- Updated dependencies [d87afb3]
  - @ontahi/core@1.0.0-alpha.15
  - @ontahi/language@1.0.0-alpha.15
  - @ontahi/react@1.0.0-alpha.15
  - @ontahi/language-codemirror@1.0.0-alpha.15

## 1.0.0-alpha.14

### Patch Changes

- Updated dependencies [d1fab2d]
- Updated dependencies [fa7968e]
  - @ontahi/core@1.0.0-alpha.14
  - @ontahi/language@1.0.0-alpha.14
  - @ontahi/react@1.0.0-alpha.14
  - @ontahi/language-codemirror@1.0.0-alpha.14

## 1.0.0-alpha.13

### Minor Changes

- 45e3083: Complete open Graph Commands whose update/delete target is a parameterized Selection. Validate
  predicate and payload substitutions from Entity schemas, project authorized reference resolution
  through Model Support, and bind the same Holes from both Semantic Console dialects before lowering
  to the existing version 3 Graph Command protocol.
- 69ccf41: Add a reusable Runtime Model Command client and let `OntahiGraphProvider` automatically invalidate
  overlapping Graph Reads for committed semantic effects from any execution on its Runtime Transport,
  including Model Commands and Devtools Console actions.

  Let Runtime transports describe their implementation kind and let Devtools compose and discover
  diagnostics directly from one routed Runtime Transport.

  Generate a portable client application catalog, retain it on Runtime Graph clients, and expose the
  resolved client session through `OntahiGraphProvider` so Devtools can discover Entities, identity,
  cache, and transport without duplicate host wiring.

- 00bc7a0: Add semantic invalidation for Entity Mutation Command hooks and expose committed mutation metadata
  from Console actions, including terminal durable Operations. Applications can execute Todo-style
  mutations without declaring React Query cache keys or post-success refetch callbacks.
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

- fb78b34: Add an explicitly projected live Event subscription capability to Runtime Protocol WebSocket
  sessions, including typed client observation and cancellation on unsubscribe or disconnect.
- ddec3e7: Allow model-command runtimes to propose canonical Graph Reads, execute them through the configured
  policy-aware dispatcher, and return their actual results. Render the canonical read and semantic
  result together in Devtools Activity.
- 3252d6c: Add the versioned `model.command` Runtime Protocol family for natural-language requests and return
  the canonical Graph Command or Operation invocation with executed results. Forward transport
  cancellation signals through Runtime Protocol dispatchers and render model requests, outcomes, and
  executed actions in Devtools Activity.
- 96d8092: Expose the bounded experimental Graph Read application contract, let both Semantic Console
  dialects author named predicate Holes, and project those Holes as schema-validated Devtools inputs
  before dispatching the unchanged canonical Graph Read request.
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
- 6e9eb49: Extend the Semantic Console with safe TS-like and declarative syntax for exact Entity mutation
  Commands and reflected Operation invocations. Lower actions through the existing `graph.command`
  and `operation` Runtime Protocol families, and let generated client Entities provide the Console's
  schemas and Operation metadata.
- 848b50d: Add experimental typed choice interactions to durable Operation runs and carry inspection and
  responses through the existing Runtime Protocol.
- 24d99ef: Derive durable Operation input interactions from their existing schemas and preserve string,
  number, Boolean, enum/literal, and nullable values through validation and substitution. Render the
  same neutral descriptors as typed controls in Devtools, including explicit null selection.

### Patch Changes

- 116f3ea: Expose payload-free Event resume evidence on durable Task snapshots. Native Task observations now
  retain the Event wait, occurrence, delivery claim, and ingress provenance needed to explain a
  restart-safe continuation without exposing the Event payload.

  Devtools renders the Event wait, ingress-driven resume, and Task completion as one causal Operation
  activity with expandable JSON details.

- b807692: Render raw JSON payloads as accessible, collapsible trees while preserving whole-payload copying.
  Present HTTP operation exchanges as request and response columns, and align timeline metadata without
  duplicating terminal snapshots.
- 9a64911: Observe durable Operation runs from the Devtools Console and answer choice or approval Interactions through Runtime Protocol.
- b2cb4fe: Present pending durable Operation interactions in Activity, identify durable Console invocations as
  start-and-observe work, and restore their WebSocket observation after transient session loss with
  bounded exponential retries.
- a2fb2b5: Add a policy-aware HTTP ingress boundary for declared Events. Authenticated provider outcomes are
  matched against explicit Event routes, normalized payloads are validated against the registered
  declaration and version, and accepted occurrences retain provider, external event, delivery, and
  receipt provenance without copying authentication secrets.

  Event ingress now drives correlated durable Task waits through the same Event Runtime contract.
  Runtimes that advertise no deduplication continue to create distinct occurrences for repeated
  provider deliveries while preserving the stable external delivery identity as provenance.

  Devtools Event details summarize external ingress provenance alongside Operation and mutation
  causation.

- Updated dependencies [45e3083]
- Updated dependencies [375368a]
- Updated dependencies [7a9bb92]
- Updated dependencies [69ccf41]
- Updated dependencies [b862f5b]
- Updated dependencies [e23b9ab]
- Updated dependencies [116f3ea]
- Updated dependencies [5f213e4]
- Updated dependencies [a35b2d0]
- Updated dependencies [8a7eaec]
- Updated dependencies [7eaddca]
- Updated dependencies [31b5311]
- Updated dependencies [0802a01]
- Updated dependencies [00bc7a0]
- Updated dependencies [03c1af6]
- Updated dependencies [7d002a0]
- Updated dependencies [3fdc296]
- Updated dependencies [c275332]
- Updated dependencies [f335200]
- Updated dependencies [db4b8c9]
- Updated dependencies [399f7f5]
- Updated dependencies [f5e085f]
- Updated dependencies [fb78b34]
- Updated dependencies [9e769f6]
- Updated dependencies [f67fa6f]
- Updated dependencies [2305a9d]
- Updated dependencies [c01cd23]
- Updated dependencies [7c2a6b9]
- Updated dependencies [c275332]
- Updated dependencies [8ab4218]
- Updated dependencies [fb78b34]
- Updated dependencies [7cf4162]
- Updated dependencies [c275332]
- Updated dependencies [b807692]
- Updated dependencies [ddec3e7]
- Updated dependencies [3252d6c]
- Updated dependencies [c275332]
- Updated dependencies [c275332]
- Updated dependencies [f552bed]
- Updated dependencies [c275332]
- Updated dependencies [c275332]
- Updated dependencies [5668f96]
- Updated dependencies [5ea8abd]
- Updated dependencies [96d8092]
- Updated dependencies [5b13c9a]
- Updated dependencies [6d3a494]
- Updated dependencies [f552bed]
- Updated dependencies [67fc06a]
- Updated dependencies [eebeeec]
- Updated dependencies [8ff883f]
- Updated dependencies [b2cb4fe]
- Updated dependencies [e114d60]
- Updated dependencies [d1d3f36]
- Updated dependencies [82d155a]
- Updated dependencies [6e9eb49]
- Updated dependencies [072ad16]
- Updated dependencies [6b3f847]
- Updated dependencies [27d5253]
- Updated dependencies [a2fb2b5]
- Updated dependencies [848b50d]
- Updated dependencies [24d99ef]
- Updated dependencies [9904cff]
  - @ontahi/core@1.0.0-alpha.13
  - @ontahi/language@1.0.0-alpha.13
  - @ontahi/react@1.0.0-alpha.13
  - @ontahi/language-codemirror@1.0.0-alpha.13

## 1.0.0-alpha.12

### Minor Changes

- 9c9b9b5: Add browser-safe runtime diagnostics, compositional transport instrumentation, and the opt-in React
  Devtools dock with application-intent summaries, progressive request/response inspection, and
  correlated operation-progress timelines in the unified Activity stream.
- e6584db: Group cached instances by entity type with collapsible groups and searchable names. Follow normalized field references to cached instances and return to the previous selection, search and detail section with Back.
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
- a8e1dbc: Add TS/Declarative switching to the Devtools Console with shared read semantics, completion,
  Boolean/enum controls, and receiver-backed table sort/limit edits. Switching never executes and
  undo/redo restores source and dialect together. Invalid drafts remain untouched. Hosts can choose
  an initial Console dialect; TS remains the default.
- cfca984: Support filtered and unfiltered exists() Console reads with completion and highlighting. Reuse
  bounded nullable Graph Read get requests and render successful results as booleans, preserving
  policy and transport errors. Reject limit and ordering modifiers for existence reads.
- 2e24549: Add Observe / Stop to the semantic Console for many queries over graph observation transports.
  Incoming snapshots update the result view and connected entity cache, remain visible in Activity,
  and can be recorded in Cache History. Cancel on Stop, drawer close, or client context replacement.

  Align Entity history settings with the other sections and theme the recording control and usage summary.

- cfca984: Add source-preserving Console limit edits and an editable limit control on Visual many-result
  tables. Applying a limit executes the current query and preserves filters, ordering, and Undo;
  the table retains its successful result and executed limit during pending or rejected reads.
- 40b6e3c: Author reflected contextual Selections in both Console dialects (`Book.parts.chapters.many()`
  and `Book through parts through chapters many`). Share semantic completion and destination Entity
  resolution across dialects, value widgets and permitted ordering suggestions. Preserve navigation
  through dialect switching and result-table edits, negotiate v2 before reading, and show canonical
  relation membership in Activity. Unsupported providers never fall back to a broader read.
- 5d9f605: Order Devtools views as Console, Activity, Cache, Settings and add a live, read-only inspector for normalized entities, aliases, cached outputs, and their explicit references. Connect the application cache through the optional clientCache prop.

  Organize selected cache entries into Data, References, and Aliases sections, with formatted, syntax-highlighted output keys and separate navigation actions.

- eea990c: Inspect graph query observation lifecycle and incoming snapshots in Activity. Add optional bounded,
  in-memory entity history with baseline capture, field differences, and retained invalidation/clear
  events, controlled from Settings and inspected in Cache History.
- 65e6d30: Add native ordered `hasMany` Relations with portable move commands, exact neighborhood conflict
  checks and deltas, natural ordered reads, in-memory and transactional PostgreSQL execution,
  Fetch/WebSocket transport support, React hooks, reflection, and semantic Devtools summaries.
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
- a8e1dbc: Share a browser-local authoring dialect preference through Devtools Settings and Explorer editors.
  Preserve Console drafts and undo history across tab navigation and convert valid drafts without
  executing when the preference changes. Add theme-aware, contrast-tested syntax highlighting for
  TS-like and Declarative Console queries and contextual Explorer predicates.
- cfca984: Add reflected Console orderBy syntax and source-preserving ordering edits. Visual result headers
  edit and execute the same Query through Runtime Transport with undo support, while retaining the
  last successful result and its ordering during draft changes, pending reads, and failures.

### Patch Changes

- a8e1dbc: Project captured Graph Read activity using the preferred authoring dialect in the activity list,
  selected detail, and visual request. Keep filtering aligned with the visible summary without
  rewriting diagnostic payloads or executing reads. Preserve nested declarative predicate grouping
  and display captured cardinality rather than inferring editor-only exists intent.
- cfca984: Compact Console results into a single toolbar with query duration, limit, and Visual/JSON controls.
  Remove repeated query and success summaries while preserving pending/stale notices and errors.
- a8e1dbc: Reopen Console completion after accepting ordering and predicate clauses so their Fields appear
  without another keystroke. Discover receiver-owned ordering permissions through a metadata-only
  graph.read request before executing data, with loading/error feedback and retry. Share that policy
  snapshot between completion, source-backed field/direction dropdowns in both dialects, and result
  headers. Preserve keyboard editing and undo, and invalidate stale metadata when Entity, transport,
  graph.read routing, or host-provided ExecutionIdentity changes. Identity changes clear prior Console
  results and cancel pending reads without discarding the draft or undo history. Support discovery through Runtime Protocol and standalone Express
  and Next.js Graph Read handlers; ordinary reads and observations retain their existing contracts.
- cfca984: Allow hosts to narrow Console ordering completions with an Entity-specific Field resolver. Devtools
  uses the same receiver capability snapshot as result headers, hiding unauthorized or unavailable
  ordering suggestions without restricting manual queries or other completion contexts.
- cfca984: Preserve Console member names as contextual identifiers in Selection fields and Entity names.
  Report structured cardinality mismatches for implicit get cardinality. Simplify Console analysis
  and result rendering while retaining source-backed controls and native accessible result status.
- cfca984: Expose opt-in, policy-derived ordering capabilities on successful Graph Reads and use them to
  enable Console result headers. Explain unavailable ordering without sending denied header actions,
  and refresh advisory permissions after transport replacement or policy rejection.
- 5397ff0: Keep diagnostic subscriber and payload-redaction failures isolated from instrumented runtime
  transports.
- Updated dependencies [d293ff1]
- Updated dependencies [14026dd]
- Updated dependencies [c16c898]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [d293ff1]
- Updated dependencies [a8e1dbc]
- Updated dependencies [cfca984]
- Updated dependencies [740cfd0]
- Updated dependencies [a8e1dbc]
- Updated dependencies [cfca984]
- Updated dependencies [a8e1dbc]
- Updated dependencies [cfca984]
- Updated dependencies [cfca984]
- Updated dependencies [740cfd0]
- Updated dependencies [40b6e3c]
- Updated dependencies [40b6e3c]
- Updated dependencies [40b6e3c]
- Updated dependencies [40b6e3c]
- Updated dependencies [6770db7]
- Updated dependencies [40b6e3c]
- Updated dependencies [5d510cc]
- Updated dependencies [40b6e3c]
- Updated dependencies [b81adfe]
- Updated dependencies [65e6d30]
- Updated dependencies [ced6a65]
- Updated dependencies [40b6e3c]
- Updated dependencies [cfca984]
- Updated dependencies [cfca984]
- Updated dependencies [740cfd0]
- Updated dependencies [d293ff1]
- Updated dependencies [b709e59]
- Updated dependencies [1ece0ce]
- Updated dependencies [b709e59]
- Updated dependencies [6770db7]
- Updated dependencies [740cfd0]
- Updated dependencies [5d9f605]
- Updated dependencies [cfca984]
- Updated dependencies [a8e1dbc]
- Updated dependencies [cfca984]
- Updated dependencies [5af84ba]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [96629f2]
- Updated dependencies [8e627d2]
  - @ontahi/core@1.0.0-alpha.12
  - @ontahi/language@1.0.0-alpha.12
  - @ontahi/language-codemirror@1.0.0-alpha.12
