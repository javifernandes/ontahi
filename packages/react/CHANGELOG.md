# @ontahi/react

## 1.0.0-alpha.36

### Patch Changes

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

## 1.0.0-alpha.35

### Patch Changes

- Updated dependencies [3d5b932]
- Updated dependencies [dd28a5a]
  - @ontahi/core@1.0.0-alpha.35

## 1.0.0-alpha.34

### Patch Changes

- Updated dependencies [b9505a0]
- Updated dependencies [b6acae4]
- Updated dependencies [b6acae4]
- Updated dependencies [8849e39]
  - @ontahi/core@1.0.0-alpha.34

## 1.0.0-alpha.33

### Patch Changes

- Updated dependencies [705ff50]
- Updated dependencies [f5c2221]
- Updated dependencies [93d5840]
- Updated dependencies [29d3272]
  - @ontahi/core@1.0.0-alpha.33

## 1.0.0-alpha.32

### Patch Changes

- Updated dependencies [5c713e3]
- Updated dependencies [1d68aa7]
- Updated dependencies [3257ca3]
- Updated dependencies [f3591d2]
  - @ontahi/core@1.0.0-alpha.32

## 1.0.0-alpha.31

### Patch Changes

- Updated dependencies [f12e263]
  - @ontahi/core@1.0.0-alpha.31

## 1.0.0-alpha.30

### Patch Changes

- @ontahi/core@1.0.0-alpha.30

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

## 1.0.0-alpha.28

### Patch Changes

- Updated dependencies [3f8b320]
- Updated dependencies [1791748]
  - @ontahi/core@1.0.0-alpha.28

## 1.0.0-alpha.27

### Patch Changes

- Updated dependencies [bee2bb8]
- Updated dependencies [b3f3cd2]
- Updated dependencies [1703d64]
- Updated dependencies [3400963]
- Updated dependencies [e413691]
- Updated dependencies [a480842]
  - @ontahi/core@1.0.0-alpha.27

## 1.0.0-alpha.26

### Patch Changes

- Updated dependencies [9759e4c]
- Updated dependencies [2f681d3]
  - @ontahi/core@1.0.0-alpha.26

## 1.0.0-alpha.25

### Patch Changes

- @ontahi/core@1.0.0-alpha.25

## 1.0.0-alpha.24

### Patch Changes

- @ontahi/core@1.0.0-alpha.24

## 1.0.0-alpha.23

### Patch Changes

- @ontahi/core@1.0.0-alpha.23

## 1.0.0-alpha.22

### Patch Changes

- 4dcd21f: Harden portable Selection factories, returning mutations, named reads, and React read-shape
  handling while completing the Query and Selection model/runtime boundary extraction.
- Updated dependencies [43d823c]
- Updated dependencies [93b700e]
- Updated dependencies [74a238e]
- Updated dependencies [97f7a68]
- Updated dependencies [4dcd21f]
  - @ontahi/core@1.0.0-alpha.22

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

## 1.0.0-alpha.20

### Patch Changes

- 70cba55: Preserve canonical Operation receiver metadata in generated client declarations, and document and
  verify that bound React invocation lifecycle, cache keys, and invalidation receive the same complete
  Operation input as functional invocation.
- Updated dependencies [4541444]
- Updated dependencies [70cba55]
- Updated dependencies [ce12994]
  - @ontahi/core@1.0.0-alpha.20

## 1.0.0-alpha.19

### Patch Changes

- Updated dependencies [246da5d]
- Updated dependencies [cc8e4e1]
- Updated dependencies [aa538e7]
- Updated dependencies [3029e2d]
  - @ontahi/core@1.0.0-alpha.19

## 1.0.0-alpha.18

### Patch Changes

- Updated dependencies [e91ded6]
- Updated dependencies [084241d]
- Updated dependencies [a3c8aa9]
- Updated dependencies [306641f]
- Updated dependencies [471f2c0]
- Updated dependencies [823e87f]
- Updated dependencies [4fa75fe]
  - @ontahi/core@1.0.0-alpha.18

## 1.0.0-alpha.17

### Patch Changes

- Updated dependencies [0f5b417]
- Updated dependencies [59bb878]
- Updated dependencies [dd8cba4]
- Updated dependencies [0454782]
  - @ontahi/core@1.0.0-alpha.17

## 1.0.0-alpha.16

### Patch Changes

- Updated dependencies [ec78c01]
- Updated dependencies [7eac013]
- Updated dependencies [35f8e2d]
- Updated dependencies [1ad6d42]
  - @ontahi/core@1.0.0-alpha.16

## 1.0.0-alpha.15

### Patch Changes

- Updated dependencies [471e2e4]
- Updated dependencies [d87afb3]
  - @ontahi/core@1.0.0-alpha.15

## 1.0.0-alpha.14

### Patch Changes

- Updated dependencies [d1fab2d]
- Updated dependencies [fa7968e]
  - @ontahi/core@1.0.0-alpha.14

## 1.0.0-alpha.13

### Minor Changes

- 375368a: Invalidate React Query Graph Reads from committed semantic mutations returned by the Runtime
  Protocol. Graph Reads now retain canonical dependency metadata independently from query keys, while
  Graph Command, Operation, and terminal durable Operation hooks prefer conservative semantic
  matching and preserve existing declared invalidation as a compatibility fallback.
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
- 3fdc296: Represent a Task suspended on a typed Interaction with an explicit `waiting` lifecycle state.
  Native and LangGraph execution now return to `running` only after one authorized, correlated
  response is atomically claimed, including after runtime recreation.

  Preserve waiting snapshots through Runtime Protocol transports, expose `isWaiting` from
  `useDurableOperation`, and keep observation active until the run reaches a terminal state.

- f335200: Carry client-local Graph Read refresh causality from semantic React invalidation into Runtime Transport diagnostics. Group causally refreshed reads and terminal operation metadata into one semantic Activity entry instead of duplicating them as top-level activity. Organize operation detail into Progress, Effects, and Runtime views so concrete refresh consequences remain distinct from lifecycle messages and lower-level protocol evidence.
- fb78b34: Add an explicitly projected live Event subscription capability to Runtime Protocol WebSocket
  sessions, including typed client observation and cancellation on unsubscribe or disconnect.
- 7cf4162: Allow `useGraphQuery` to opt into complete-snapshot live observation while preserving the authored
  Query, Graph Client Cache normalization, semantic mutation behavior, and deterministic cancellation.

### Patch Changes

- e23b9ab: Invalidate client queries from executed canonical Graph Commands and registered Operation bridge
  metadata, allowing model-triggered mutations to refresh affected application state without
  application-specific refetch callbacks.
- b2cb4fe: Present pending durable Operation interactions in Activity, identify durable Console invocations as
  start-and-observe work, and restore their WebSocket observation after transient session loss with
  bounded exponential retries.
- Updated dependencies [45e3083]
- Updated dependencies [7a9bb92]
- Updated dependencies [69ccf41]
- Updated dependencies [b862f5b]
- Updated dependencies [116f3ea]
- Updated dependencies [5f213e4]
- Updated dependencies [a35b2d0]
- Updated dependencies [8a7eaec]
- Updated dependencies [7eaddca]
- Updated dependencies [31b5311]
- Updated dependencies [0802a01]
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
- Updated dependencies [e114d60]
- Updated dependencies [d1d3f36]
- Updated dependencies [82d155a]
- Updated dependencies [072ad16]
- Updated dependencies [6b3f847]
- Updated dependencies [27d5253]
- Updated dependencies [a2fb2b5]
- Updated dependencies [848b50d]
- Updated dependencies [24d99ef]
- Updated dependencies [9904cff]
  - @ontahi/core@1.0.0-alpha.13

## 1.0.0-alpha.12

### Minor Changes

- 40b6e3c: Connect contextual Selection reads through application storage and remote clients. In-memory and
  PostgreSQL storage declare graphReadCapabilities.relationSelections, which enables application
  Graph Read v2 receivers while retaining explicit per-hop policy grants.

  Remote and React graph clients discover the target's v2 capability before each contextual read,
  using the same transport options for metadata and execution. Ordinary reads stay v1 with no
  extra requests; missing capabilities and read denials never fall back to v1 or prefetch IDs.

  Custom RemoteGraphReadTransport implementations now accept GraphReadFamilyRequest (metadata and
  v1/v2 reads); narrow by kind before reading mode or selection. Contextual observation remains
  unsupported pending source-change invalidation.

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
- 5af84ba: Unify Fetch Operation, Graph Read, Graph Command, and Durable inspection clients behind one Runtime Transport and `/runtime` endpoint by default, with correlated family exchanges and explicit per-family legacy endpoint compatibility.
- 96629f2: Add a versioned WebSocket Runtime Protocol session, a multiplexed browser Runtime Transport with
  pushed Durable Operation progress, and an Express server projection with receiver-owned session
  context and host-controlled upgrade authorization. Schema-backed Operation inputs are made
  portable before either Fetch or WebSocket Runtime Protocol transmission.

### Patch Changes

- 6770db7: Release idle remote Graph observation subscriptions by aborting their lifetime signal before
  waiting for iterator closure. Forward cancellation through the React Runtime Transport bridge
  without changing caller options or other subscriptions. Verify classified membership changes,
  shared canonical cache identity and host-driven React query invalidation across real provider reads.
- 9c9b9b5: Infer portable client input values for schema-backed Durable Operation hooks.
- d293ff1: Accept schema-native client input types in `getOperationQueryKey`, matching the query hook overloads so portable references do not require server-only reference brands.
- 5d9f605: Reconcile successful useGraphQuery reads and refetches into the provider's normalized client cache, including nested selected entities and query outputs. Cache inspection now includes initial page data and refreshed values after mutations, with correct singular and scalar result shapes.
- 5d9f605: Present cached outputs using semantic read and operation names, selection summaries, and visible identity scopes. Keep complete cache keys in an expandable JSON view. Graph and operation query hooks attach optional descriptive source metadata to output records; this metadata does not confer freshness or change reconciliation policy.
- 8e627d2: Harden WebSocket Runtime sessions by bounding completed request identity retention, releasing
  observation and socket resources deterministically, reporting handshake send failures, and making
  Express upgrade-boundary ownership explicit.
- Updated dependencies [d293ff1]
- Updated dependencies [14026dd]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [d293ff1]
- Updated dependencies [a8e1dbc]
- Updated dependencies [cfca984]
- Updated dependencies [740cfd0]
- Updated dependencies [40b6e3c]
- Updated dependencies [40b6e3c]
- Updated dependencies [40b6e3c]
- Updated dependencies [6770db7]
- Updated dependencies [40b6e3c]
- Updated dependencies [b81adfe]
- Updated dependencies [65e6d30]
- Updated dependencies [ced6a65]
- Updated dependencies [cfca984]
- Updated dependencies [cfca984]
- Updated dependencies [740cfd0]
- Updated dependencies [d293ff1]
- Updated dependencies [6770db7]
- Updated dependencies [740cfd0]
- Updated dependencies [5d9f605]
- Updated dependencies [cfca984]
- Updated dependencies [5af84ba]
- Updated dependencies [6770db7]
- Updated dependencies [6770db7]
- Updated dependencies [96629f2]
- Updated dependencies [8e627d2]
  - @ontahi/core@1.0.0-alpha.12

## 1.0.0-alpha.11

### Patch Changes

- @ontahi/core@1.0.0-alpha.11

## 1.0.0-alpha.10

### Patch Changes

- Updated dependencies [a389b29]
- Updated dependencies [36f16e8]
  - @ontahi/core@1.0.0-alpha.10

## 1.0.0-alpha.9

### Minor Changes

- 3069b93: Make reflected Entity instances the Explorer's primary canvas when data reads are available, using
  a searchable Entity switcher instead of a permanent sidebar, with Operations exposed as contextual
  Actions and Schema as a secondary floating affordance.

  Reflect statically authorized Entity mutation fields and actions into Explorer so scalar cells can
  be edited inline and exact rows can be deleted through the remote graph Command boundary.

- 015893f: Keep schema-only Entities in generated clients and add reflected Entity creation to the Explorer.

  Expose forward and inverse related-instance reads, counts, and drill-downs through in-memory and
  PostgreSQL storage, the Ontahi application runtime, Express, and the default React fetch client.
  Make the in-memory Data Graph runtime transactional so atomic Operations have the same local
  execution contract as transactional adapters.

- 31878c3: Bridge portable identity-scoped Entity Mutation Commands through a versioned default-deny remote
  boundary. Create, exact update, and exact delete now execute through PostgreSQL and Fetch with
  server-owned schema validation, explicit per-action mutation/result Field allowlists, exact deltas,
  and structured cardinality rejections.
- 8def4c1: Add a transport-neutral Runtime Transport with asynchronous Durable Operation observation. The
  Fetch implementation sends versioned `durable.operation.inspect` requests and owns polling and
  abort behavior, React hooks consume snapshots without selecting a delivery strategy, and Express
  can project an explicitly configured Runtime Protocol dispatcher at one host-owned path.
- ea87f14: Add reflected atomic Domain Operations with `operation.atomic(...)`. Core derives the Data Graph
  atomicity requirement, the server runner owns the complete transaction boundary, generated clients
  preserve the contract, and React/Explorer report whether the current runtime can execute locally,
  bridge to an authority, or cannot satisfy the requirement.

### Patch Changes

- Updated dependencies [82654bc]
- Updated dependencies [0544f8b]
- Updated dependencies [2ed9511]
- Updated dependencies [926919d]
- Updated dependencies [a5d07f1]
- Updated dependencies [71b3d4d]
- Updated dependencies [015893f]
- Updated dependencies [31878c3]
- Updated dependencies [caf7b08]
- Updated dependencies [5a9246f]
- Updated dependencies [8def4c1]
- Updated dependencies [2242b00]
- Updated dependencies [ea87f14]
- Updated dependencies [58fcaae]
- Updated dependencies [3a3119b]
  - @ontahi/core@1.0.0-alpha.9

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

- 2d526f3: Reflect semantic Relation descriptors, render portable Entity references as navigable identity, and
  support read-only related-instance panels through a host-provided Query-backed reader. Schema
  reflection also exposes undeclared inverse endpoints as non-executable, read-only topology.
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

### Patch Changes

- Updated dependencies [aa8659c]
- Updated dependencies [213f4ec]
- Updated dependencies [2d526f3]
- Updated dependencies [0ad7a06]
- Updated dependencies [4dd7be4]
- Updated dependencies [0247a29]
- Updated dependencies [fd725a2]
- Updated dependencies [3165893]
- Updated dependencies [f3f292c]
- Updated dependencies [ca98ccd]
- Updated dependencies [f579e0f]
- Updated dependencies [302e4d3]
  - @ontahi/core@1.0.0-alpha.8

## 0.1.0-alpha.7

### Patch Changes

- Updated dependencies [9f5aff6]
  - @ontahi/core@0.1.0-alpha.7

## 0.1.0-alpha.6

### Minor Changes

- 5e4217d: Bind generated client Entity facades to direct or Fetch-backed runtimes for fluent Query execution
  outside React hooks while preserving their portable Views, Refs, and Domain Operations.

### Patch Changes

- Updated dependencies [221c150]
- Updated dependencies [221c150]
- Updated dependencies [221c150]
- Updated dependencies [5e4217d]
- Updated dependencies [221c150]
- Updated dependencies [221c150]
  - @ontahi/core@0.1.0-alpha.6

## 0.1.0-alpha.5

### Minor Changes

- d48cab0: Add portable generated-client Query entry points, explicit read intents, shared execution identity,
  canonical identity-scoped React query keys, a conventional Fetch graph client, and bound
  first-class Operation invocation hooks.
- 48278b4: Add a Fetch-backed React graph-read executor, preserve typed Effect failures across the browser
  Promise boundary, and let Express applications expose policy-scoped reads from their configured
  application storage and invocation context without constructing a dispatcher manually.

### Patch Changes

- Updated dependencies [d48cab0]
- Updated dependencies [21a8693]
- Updated dependencies [7b4c9dc]
- Updated dependencies [b8765da]
- Updated dependencies [48278b4]
  - @ontahi/core@0.1.0-alpha.5

## 0.1.0-alpha.4

### Minor Changes

- 9cfa0bc: Carry recursive Views through projectable Operation invocations and expose typed `.as(view)`
  results to React Operation queries.

### Patch Changes

- Updated dependencies [74dac66]
- Updated dependencies [be2af8f]
- Updated dependencies [d46a878]
- Updated dependencies [9cfa0bc]
- Updated dependencies [8321558]
  - @ontahi/core@0.1.0-alpha.4

## 0.1.0-alpha.3

### Patch Changes

- 04b573a: Add opt-in, JSON-safe internal operation error causes for development diagnostics while keeping
  transported failures sanitized by default. Preserve transported operation failures as serializable
  React error causes.
- Updated dependencies [04b573a]
  - @ontahi/core@0.1.0-alpha.3

## 0.1.0-alpha.2

### Patch Changes

- Updated dependencies [dfd0ddc]
  - @ontahi/core@0.1.0-alpha.2

## 0.1.0-alpha.1

### Patch Changes

- Updated dependencies [451eda5]
  - @ontahi/core@0.1.0-alpha.1
