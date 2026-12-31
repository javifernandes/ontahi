# @ontahi/mysql

## 1.0.0-alpha.36

### Patch Changes

- f4cc267: Expose the experimental checkpoint persistence contract used by the Entity-backed Task worker for fenced claims, renewal, and writes. Verify the same lease and retained Event settlement behavior over direct PostgreSQL and a PostgREST RPC prototype.
- c481cae: Add opt-in Entity-backed TaskStorage for explicit Durable Operation checkpoints in SQLite, PostgreSQL, and MySQL, with recoverable worker leases and support for durable Interaction and timer waits. The same-store retained Event profile commits delivery acknowledgement together with the execution checkpoint.

  Add explicit atomic Event publication for business Operations when the Graph and retained Event runtime share a SQLite, PostgreSQL, or MySQL transaction.

  The Entity-backed task binding supports idempotent admission and retains ordered snapshots across hosts.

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

### Patch Changes

- Updated dependencies [3f8b320]
- Updated dependencies [1791748]
  - @ontahi/core@1.0.0-alpha.28
  - @ontahi/sql@1.0.0-alpha.28

## 1.0.0-alpha.27

### Patch Changes

- Updated dependencies [bee2bb8]
- Updated dependencies [b3f3cd2]
- Updated dependencies [1703d64]
- Updated dependencies [3400963]
- Updated dependencies [e413691]
- Updated dependencies [a480842]
  - @ontahi/core@1.0.0-alpha.27
  - @ontahi/sql@1.0.0-alpha.27

## 1.0.0-alpha.26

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

- 13133b1: Add an independently composable MySQL durable Event Runtime with retained occurrences, correlated
  subscriptions, leased claims, retries, acknowledgement, cancellation, and host-owned schema SQL.
- 5668f96: Add independently composable MySQL Task Storage with InnoDB-backed atomic Interaction and Event-wait
  claims, restart-safe checkpoints, schema SQL, conformance evidence, and a public
  `@ontahi/mysql/tasks` entrypoint. Add Core adapter-author helpers for the provider-neutral Task
  Storage facade and patch semantics shared by durable storage implementations.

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

- b81adfe: Add MySQL 8.4/InnoDB storage with exact CRUD results, explicit-target upsert, primary-key updates,
  Entity Mutation deltas, direct/many-to-many/ordered Relationship Commands, transactions, command
  savepoints, and reflected Entity data. Include concurrent constraint tests and a Todo Express
  configuration with persistence verified across host restarts.

  Extract shared mappings, query compilation, and read materialization into @ontahi/sql while
  preserving PostgreSQL's public entrypoints and provider-owned mutation implementation.

  Preserve explicit relation mappings during Core application composition so physical join mappings
  remain available to the storage adapter. Date/time, JSON, large-number conformance, and broader
  schema diagnostics continue separately in Plan 151b.

- f16a848: Support contextual Selection reads in MySQL using the shared SQL correlated-EXISTS compiler, including nested/self navigation, set composition, many-to-many membership and final read shaping. MySQL storage now advertises Graph Read v2 relational Selection support; receivers retain per-hop grants and policy scopes. No source-ID prefetch is used. Contextual Commands, composite many-to-many identities and virtual filter fields remain unsupported.

### Patch Changes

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
