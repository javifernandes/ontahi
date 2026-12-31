# @ontahi/postgres

## 1.0.0-alpha.36

### Patch Changes

- f4cc267: Expose the experimental checkpoint persistence contract used by the Entity-backed Task worker for fenced claims, renewal, and writes. Verify the same lease and retained Event settlement behavior over direct PostgreSQL and a PostgREST RPC prototype.
- c481cae: Add opt-in Entity-backed TaskStorage for explicit Durable Operation checkpoints in SQLite, PostgreSQL, and MySQL, with recoverable worker leases and support for durable Interaction and timer waits. The same-store retained Event profile commits delivery acknowledgement together with the execution checkpoint.

  Add explicit atomic Event publication for business Operations when the Graph and retained Event runtime share a SQLite, PostgreSQL, or MySQL transaction.

  The Entity-backed task binding supports idempotent admission and retains ordered snapshots across hosts.

- bfbf1c0: Allow receiver-owned relational Selections to scope Graph Read. Reuse a bounded membership
  Selection as a guard for an exact-target update in an atomic Operation, with native in-memory
  and PostgreSQL execution and fail-closed provider capability checks.

  Successful guarded updates notify transaction-local observers and record only the changed
  target for committed observers. SQL membership guards preserve equality against null.

- f4cc267: Add a PostgREST checkpoint worker for host-owned RPCs. Share fenced execution and lease renewal with direct SQL, including an ownership-checked load before dispatching a checkpoint step.
- Updated dependencies [344eb30]
- Updated dependencies [cc665b8]
- Updated dependencies [344eb30]
- Updated dependencies [61fc32a]
- Updated dependencies [344eb30]
- Updated dependencies [344eb30]
- Updated dependencies [c91f340]
- Updated dependencies [f4cc267]
- Updated dependencies [33ea801]
- Updated dependencies [f21fc47]
- Updated dependencies [2673160]
- Updated dependencies [c481cae]
- Updated dependencies [fedfeaa]
- Updated dependencies [fedfeaa]
- Updated dependencies [09c53b6]
- Updated dependencies [bfbf1c0]
- Updated dependencies [108a313]
- Updated dependencies [108a313]
- Updated dependencies [108a313]
- Updated dependencies [108a313]
- Updated dependencies [108a313]
- Updated dependencies [4a076a5]
- Updated dependencies [2042d07]
- Updated dependencies [108a313]
- Updated dependencies [fedfeaa]
- Updated dependencies [fedfeaa]
- Updated dependencies [f2e6dcf]
- Updated dependencies [33ea801]
- Updated dependencies [17d91be]
- Updated dependencies [2673160]
- Updated dependencies [612c0a8]
- Updated dependencies [233416a]
- Updated dependencies [f4cc267]
- Updated dependencies [c708828]
  - @ontahi/core@1.0.0-alpha.36
  - @ontahi/sql@1.0.0-alpha.36

## 1.0.0-alpha.35

### Patch Changes

- Updated dependencies [3d5b932]
- Updated dependencies [dd28a5a]
  - @ontahi/core@1.0.0-alpha.35
  - @ontahi/sql@1.0.0-alpha.35

## 1.0.0-alpha.34

### Patch Changes

- Updated dependencies [b9505a0]
- Updated dependencies [b6acae4]
- Updated dependencies [b6acae4]
- Updated dependencies [8849e39]
  - @ontahi/core@1.0.0-alpha.34
  - @ontahi/sql@1.0.0-alpha.34

## 1.0.0-alpha.33

### Patch Changes

- Updated dependencies [705ff50]
- Updated dependencies [f5c2221]
- Updated dependencies [93d5840]
- Updated dependencies [29d3272]
  - @ontahi/core@1.0.0-alpha.33
  - @ontahi/sql@1.0.0-alpha.33

## 1.0.0-alpha.32

### Patch Changes

- 3257ca3: Keep the accepted storage revision when a replicated collection observation changes neither records
  nor frontier. PostgreSQL checks that revision without reloading the snapshot. Frontier-only
  advances still persist, and an observation based on a superseded revision is rejected.
- 87d33e3: Expose read-only Task Runs column checks for PostgreSQL and Supabase hosts.
- Updated dependencies [5c713e3]
- Updated dependencies [1d68aa7]
- Updated dependencies [3257ca3]
- Updated dependencies [d599e1e]
- Updated dependencies [f3591d2]
  - @ontahi/core@1.0.0-alpha.32
  - @ontahi/sql@1.0.0-alpha.32

## 1.0.0-alpha.31

### Patch Changes

- Updated dependencies [f12e263]
  - @ontahi/core@1.0.0-alpha.31
  - @ontahi/sql@1.0.0-alpha.31

## 1.0.0-alpha.30

### Patch Changes

- @ontahi/core@1.0.0-alpha.30
  - @ontahi/sql@1.0.0-alpha.30

## 1.0.0-alpha.29

### Minor Changes

- 2320402: Support one-shot durable Task timers in LangGraph. A worker can discover and resume due PostgreSQL Task checkpoints independently of snapshot reads and observation. An Event wait can opt into continuing on timeout using the same polling entry point. Provider-idempotent retries compose with that timer to preserve the provider key and attempt budget across restart.
- 1c4801c: Expose LangGraph's `runEventsOnce()` for workers to discover retained Event waits and recover claimed Event continuations through PostgreSQL without client observation. Apply the updated Task schema for the Event discovery index.
- e177728: Journal Vercel Workflow submissions on the PostgreSQL Task and recover unlinked submissions through a host worker. Apply the updated Task schema for the submission discovery index.
- 9db4e3f: Support explicit Task timer transitions and opt-in Event timeout continuation with Workflow sleeps and persisted Task checkpoints. Timer waits require Task Storage with conditional updates and atomic timer claims by identity. Verify that provider-idempotent retry backoff preserves the run, provider key, and attempt budget after a Local World worker restart.

### Patch Changes

- Updated dependencies [51e2178]
- Updated dependencies [2320402]
- Updated dependencies [1c4801c]
- Updated dependencies [5a4c187]
- Updated dependencies [299d0e2]
- Updated dependencies [e177728]
- Updated dependencies [9db4e3f]
  - @ontahi/core@1.0.0-alpha.29
  - @ontahi/sql@1.0.0-alpha.29

## 1.0.0-alpha.28

### Minor Changes

- 1791748: Add a timer transition to explicit Tasks. PostgreSQL persists the deadline and resumes the same run from its saved checkpoint when due. PostgreSQL also supports continuing an Event wait on timeout, with one winner recorded under the worker lease. LangGraph and Vercel Workflow report these timer features as unsupported.

  Compose durable timers with checkpointed retries for provider-idempotent Task effects. The retry preserves the provider key and attempt budget across worker restarts.

### Patch Changes

- Updated dependencies [3f8b320]
- Updated dependencies [1791748]
  - @ontahi/core@1.0.0-alpha.28
  - @ontahi/sql@1.0.0-alpha.28

## 1.0.0-alpha.27

### Minor Changes

- 8e52aa5: Renew PostgreSQL Task worker leases during execution. A recovered run retains its checkpoint and expired or revoked workers cannot renew their old claims. The worker also provides an abortable polling loop with a configurable idle interval.

### Patch Changes

- 1703d64: Use atomic Task Storage admission for explicit LangGraph tasks. Retain the prepared checkpoint after ambiguous external effects so equivalent start requests return the original run with `reconciliation-required`.

  Fence LangGraph execution writes with a Task Storage lease. A worker can recover an expired run from its Task checkpoint while late writes from the former owner are rejected.

  Support active-run cancellation for LangGraph with conditional Task Storage. Revoking the lease prevents later execution writes and preserves ambiguous admission for reconciliation.

  Renew the execution lease while a LangGraph invocation is active so long-running steps retain ownership.

  Resume LangGraph Tasks from retained Events with a configured durable Event Runtime and conditional Task Storage. Use the atomic Task checkpoint claim to prevent competing hosts from consuming the wait twice.

- 174439a: Keep PostgreSQL Task observations in numeric journal order when a poll spans sequence numbers with different digit counts.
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

- Updated dependencies [bee2bb8]
- Updated dependencies [b3f3cd2]
- Updated dependencies [1703d64]
- Updated dependencies [3400963]
- Updated dependencies [e413691]
- Updated dependencies [a480842]
  - @ontahi/core@1.0.0-alpha.27
  - @ontahi/sql@1.0.0-alpha.27

## 1.0.0-alpha.26

### Minor Changes

- 9759e4c: Add a provider-neutral replicated collection observer contract and in-memory acceptance runner with
  bootstrap, incremental, validation, repair, idempotent change application, and stale-writer
  protection. Persist accepted snapshots through a storage-owned compare-and-swap port, selecting the
  active Entity storage by default while retaining a custom-adapter escape hatch. This begins
  `ontahi://plans/172-replicated-collection-observer-and-acceptance-runner` and evolves
  `ontahi.model.replicated-versioned-model`.

### Patch Changes

- Updated dependencies [9759e4c]
- Updated dependencies [2f681d3]
  - @ontahi/core@1.0.0-alpha.26
  - @ontahi/sql@1.0.0-alpha.26

## 1.0.0-alpha.25

### Patch Changes

- @ontahi/core@1.0.0-alpha.25
  - @ontahi/sql@1.0.0-alpha.25

## 1.0.0-alpha.24

### Patch Changes

- @ontahi/core@1.0.0-alpha.24
  - @ontahi/sql@1.0.0-alpha.24

## 1.0.0-alpha.23

### Patch Changes

- @ontahi/core@1.0.0-alpha.23
  - @ontahi/sql@1.0.0-alpha.23

## 1.0.0-alpha.22

### Patch Changes

- Updated dependencies [43d823c]
- Updated dependencies [93b700e]
- Updated dependencies [74a238e]
- Updated dependencies [97f7a68]
- Updated dependencies [4dcd21f]
  - @ontahi/core@1.0.0-alpha.22
  - @ontahi/sql@1.0.0-alpha.22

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
  - @ontahi/sql@1.0.0-alpha.21

## 1.0.0-alpha.20

### Patch Changes

- Updated dependencies [4541444]
- Updated dependencies [70cba55]
- Updated dependencies [ce12994]
  - @ontahi/core@1.0.0-alpha.20
  - @ontahi/sql@1.0.0-alpha.20

## 1.0.0-alpha.19

### Minor Changes

- 246da5d: Add bounded exact-subject Task Run discovery across in-memory, PostgreSQL, MySQL, and Supabase Task
  Storage so server-owned application code can reconnect durable execution to domain context after
  losing the initiating Task Run reference.

### Patch Changes

- Updated dependencies [246da5d]
- Updated dependencies [cc8e4e1]
- Updated dependencies [aa538e7]
- Updated dependencies [3029e2d]
  - @ontahi/core@1.0.0-alpha.19
  - @ontahi/sql@1.0.0-alpha.19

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
  - @ontahi/sql@1.0.0-alpha.18

## 1.0.0-alpha.17

### Minor Changes

- 0f5b417: Add durable delayed-retry and terminal-failure outcomes for Event delivery, prove them through the
  provider-neutral conformance suite, and classify terminal HTTP egress responses without retrying.
- dd8cba4: Add an explicitly bounded, payload-free durable Event Delivery inspection capability and implement
  current-state snapshots for the PostgreSQL and MySQL Event Runtimes.

### Patch Changes

- a999fe0: Add framework-neutral Operation and Event ingress composition plus a minimal bounded `node:http`
  host to `@ontahi/runtime-http`. Express and Next.js now reuse the same handler, and PostgreSQL proves
  durable signed HTTP Event egress across retry, runtime recreation, and final acknowledgement.
- 59bb878: Apply receiver-owned Graph Read policy scopes to nested Relation populations before ordering,
  limits, and materialization across the in-memory, PostgreSQL, MySQL, and Supabase runtimes.
- Updated dependencies [0f5b417]
- Updated dependencies [59bb878]
- Updated dependencies [dd8cba4]
- Updated dependencies [0454782]
  - @ontahi/core@1.0.0-alpha.17
  - @ontahi/sql@1.0.0-alpha.17

## 1.0.0-alpha.16

### Patch Changes

- Updated dependencies [ec78c01]
- Updated dependencies [7eac013]
- Updated dependencies [35f8e2d]
- Updated dependencies [1ad6d42]
  - @ontahi/core@1.0.0-alpha.16
  - @ontahi/sql@1.0.0-alpha.16

## 1.0.0-alpha.15

### Patch Changes

- Updated dependencies [471e2e4]
- Updated dependencies [d87afb3]
  - @ontahi/core@1.0.0-alpha.15
  - @ontahi/sql@1.0.0-alpha.15

## 1.0.0-alpha.14

### Patch Changes

- Updated dependencies [d1fab2d]
- Updated dependencies [fa7968e]
  - @ontahi/core@1.0.0-alpha.14
  - @ontahi/sql@1.0.0-alpha.14

## 1.0.0-alpha.13

### Minor Changes

- 9e769f6: Add a provider-neutral Task Storage conformance verifier and independently composable PostgreSQL
  Task Storage with atomic Interaction and Event-wait claims, restart-safe checkpoints, schema SQL,
  and a public `@ontahi/postgres/tasks` entrypoint.
- 6d3a494: Add provider-neutral durable Event delivery contracts and a PostgreSQL Event Runtime with retained
  occurrences, stable correlated subscriptions, leased claims, acknowledgement, retry, cancellation,
  and an adapter conformance verifier.

### Patch Changes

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
  - @ontahi/sql@1.0.0-alpha.13

## 1.0.0-alpha.12

### Minor Changes

- 40b6e3c: Execute local contextual Selection reads in PostgreSQL as correlated EXISTS subqueries, without
  prefetching source IDs. Nested/self relations, direct belongs-to/has-many joins, and single-identity
  many-to-many joins preserve set membership before final projection, ordering, limits and counts.
  SQL compilation requires explicit receiver-owned Selection mappings; custom SQL runtimes remain
  opted out. Composite edge joins and virtual filter fields fail explicitly. Commands and graph read
  protocol v1 still reject relational membership until their authority/transport contracts are implemented.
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

### Patch Changes

- b81adfe: Add MySQL 8.4/InnoDB storage with exact CRUD results, explicit-target upsert, primary-key updates,
  Entity Mutation deltas, direct/many-to-many/ordered Relationship Commands, transactions, command
  savepoints, and reflected Entity data. Include concurrent constraint tests and a Todo Express
  configuration with persistence verified across host restarts.

  Extract shared mappings, query compilation, and read materialization into @ontahi/sql while
  preserving PostgreSQL's public entrypoints and provider-owned mutation implementation.

  Preserve explicit relation mappings during Core application composition so physical join mappings
  remain available to the storage adapter. Date/time, JSON, large-number conformance, and broader
  schema diagnostics continue separately in Plan 151b.

- 22d6848: Restrict PostgreSQL `SELECT` lists to caller-selected Fields plus the internal join keys required
  for Relations, avoiding transfer of unselected wide columns while preserving public result shapes.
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
  - @ontahi/sql@1.0.0-alpha.12

## 1.0.0-alpha.11

### Patch Changes

- 1b62f19: Compile selected Relations without traversing cyclic Entity definitions while discovering derived Fields.
- @ontahi/core@1.0.0-alpha.11

## 1.0.0-alpha.10

### Patch Changes

- 36f16e8: Allow scalar Entity fields to declare a reusable semantic value type with `field.named`. Reflected
  Entity data and operation schemas preserve that type so Explorer controls can be selected from the
  domain model instead of field-name conventions. The Todo example now declares `Color` this way,
  and Explorer renders it with a color picker while simplifying required one-Entity selections.
- Updated dependencies [a389b29]
- Updated dependencies [36f16e8]
  - @ontahi/core@1.0.0-alpha.10

## 1.0.0-alpha.9

### Minor Changes

- 0544f8b: Add typed `if` conditions to exact Ref-targeted Entity update/delete Commands. In-memory,
  PostgreSQL, Supabase, and remote execution apply identity and authorized equality conditions in one
  atomic mutation, return one authority-safe rejection when it does not apply, and use a fail-closed
  wire version so older servers cannot silently execute an unconditional mutation.
- 926919d: Add virtual read-only derived Fields backed by portable Model Expressions. Codegen compiles natural
  Field and Relation expressions, Core reflects and evaluates exact dependencies in memory,
  PostgreSQL lowers the same IR to authorized graph reads, and Explorer presents derived metadata and
  runtime values without exposing assignment.
- 015893f: Keep schema-only Entities in generated clients and add reflected Entity creation to the Explorer.

  Expose forward and inverse related-instance reads, counts, and drill-downs through in-memory and
  PostgreSQL storage, the Ontahi application runtime, Express, and the default React fetch client.
  Make the in-memory Data Graph runtime transactional so atomic Operations have the same local
  execution contract as transactional adapters.

- 31878c3: Bridge portable identity-scoped Entity Mutation Commands through a versioned default-deny remote
  boundary. Create, exact update, and exact delete now execute through PostgreSQL and Fetch with
  server-owned schema validation, explicit per-action mutation/result Field allowlists, exact deltas,
  and structured cardinality rejections.
- 2242b00: Add portable `relationConstraint.countAtMost(...)` metadata and prospective in-memory enforcement
  for direct to-many Relations. PostgreSQL now serializes competing additions on the destination
  endpoint before evaluating the aggregate from a fresh transaction snapshot, while Supabase fails
  closed until its RPC can provide the same authority-serialized guarantee.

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

- aa8659c: Define an optional compositional Data Graph transaction capability and implement it for PostgreSQL
  with one checked-out connection, typed callback failures, and real commit/rollback behavior.
- 4b5b893: Execute direct Relationship Commands through PostgreSQL with atomic conditional to-one assignment.
- f579e0f: Resolve direct Relation constraints against canonical participants and enforce portable
  source/target eligibility atomically across PostgreSQL and Supabase direct and many-to-many
  Relationship Commands, preserving structured rejection descriptors without partial edge changes.

### Patch Changes

- ca98ccd: Execute direct Relationship Commands through an atomic invoker-rights Supabase RPC, and resolve
  constrained inverse `hasMany` Relations from a unique target `belongsTo` field when `via` is omitted.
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

### Patch Changes

- Updated dependencies [221c150]
- Updated dependencies [221c150]
- Updated dependencies [221c150]
- Updated dependencies [5e4217d]
- Updated dependencies [221c150]
- Updated dependencies [221c150]
  - @ontahi/core@0.1.0-alpha.6

## 0.1.0-alpha.5

### Patch Changes

- Updated dependencies [d48cab0]
- Updated dependencies [21a8693]
- Updated dependencies [7b4c9dc]
- Updated dependencies [b8765da]
- Updated dependencies [48278b4]
  - @ontahi/core@0.1.0-alpha.5

## 0.1.0-alpha.4

### Patch Changes

- Updated dependencies [74dac66]
- Updated dependencies [be2af8f]
- Updated dependencies [d46a878]
- Updated dependencies [9cfa0bc]
- Updated dependencies [8321558]
  - @ontahi/core@0.1.0-alpha.4

## 0.1.0-alpha.3

### Patch Changes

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
