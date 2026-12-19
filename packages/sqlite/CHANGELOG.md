# @ontahi/sqlite

## 1.0.0-alpha.36

### Minor Changes

- c708828: Support SQLite Data Graph observation through polling. Root subscriptions emit an initial snapshot
  followed by changed results, with a configurable polling interval.
- c708828: Add a SQLite Event Runtime for retained occurrences and leased delivery through polling. SQLite
  Task Storage can discover waiting Event continuations for LangGraph workers after a restart.
- c708828: Support cross-process SQLite Task snapshot polling and lease-guarded updates. LangGraph observes
  persisted snapshots when Task Storage supplies them. A replacement executor can recover a known
  SQLite Task run after the previous worker's lease expires.
- d1e3ff9: Adapt a host-owned SQLite WASM OO1 database to the SQLite Data Graph runtime.

### Patch Changes

- 3cc6ba9: Execute relational Selections in SQLite Data Graph reads, including many-to-many membership filters.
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
- Updated dependencies [4a076a5]
- Updated dependencies [2042d07]
- Updated dependencies [f2e6dcf]
- Updated dependencies [33ea801]
- Updated dependencies [17d91be]
- Updated dependencies [2673160]
- Updated dependencies [612c0a8]
- Updated dependencies [233416a]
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

- d599e1e: Add an initial SQLite Data Graph adapter with parameterized graph reads, Entity CRUD and compositional transactions over a host-owned SQLite connection.

  Allow SQL dialects to encode selection parameters using the field definition, so SQLite can match JSON values using their stored representation.

- fa82175: Support explicit-target merge and ignore upsert in SQLite Data Graph, with atomic batches and returned records.

  Support link and unlink for direct SQLite Data Graph Relations, with exact deltas, assignment preconditions, and Relation constraints.

  Support many-to-many link and unlink and ordered Relation moves in SQLite, with exact deltas and positional preconditions.

  Preserve boolean identities in SQLite Relation reads, comparisons, and mutation deltas.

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

## 1.0.0-alpha.30

### Minor Changes

- 319daeb: Add SQLite Task Storage with durable checkpoints, atomic task admission and Interaction and Event-wait claims, and process restart support with the in-process Task runtime.

### Patch Changes

- @ontahi/core@1.0.0-alpha.30
