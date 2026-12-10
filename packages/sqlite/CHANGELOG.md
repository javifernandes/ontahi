# @ontahi/sqlite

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
