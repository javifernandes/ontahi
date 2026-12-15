# 179 — Browser-local Operation runtime

Status: current
Advances: ontahi.goal.execution-independence
Shapes: [Execution Host](../../atlas/items/application-architecture-surface/execution-host.md),
[Operation Invocation](../../atlas/items/model/operation-invocation.md),
[Unit of Work](../../atlas/items/model/unit-of-work.md)

The browser and Node comparison is a bounded example of preserving Operation behavior across
evaluators. Its connection to [Execution Independence](../../atlas/items/goals/execution-independence.md)
is a retrospective interpretation.

## Intent

Run a small Ontahí application entirely in a browser, starting with the existing in-memory Data Graph.
Prove that the same Entity declarations, Domain Operations, and UnitOfWork semantics can execute
in a browser tab and on the existing Node host. Treat the browser as Ontahí's first full
application runtime outside the web server.

The object-model claim is that an operation belongs to the object or relation whose behavior it
expresses. Where the operation runs, who supplies its capabilities, and where state lives are
composition decisions. A small app makes that claim testable before adding the coordination
problems of a larger system.

## Runtime model

Describe deployments along independent dimensions: execution host (browser or Node), invocation
path (direct or transported), storage guarantees (volatile, persistent, transactional), and
authority (local or server-established). The pilot uses browser execution, direct invocation,
volatile storage, and a local identity. The parity harness uses Node with the same model and
in-memory adapter. A future hosted deployment can establish trusted identity at ingress and choose
durable storage while reusing portable domain behavior.

Define UnitOfWork as the execution scope for one top-level invocation. Normally nested Operations
share scoped resources, Ref resolution, and mutation reporting. Independent invocations own separate
scopes, even when they overlap. A child scope may override resources and owns its own Ref cache.
Transactional rollback requires an adapter with that capability. The existing in-memory adapter
supports the pilot's ordinary Operations and should reject a compositional transaction before
executing its body.

## Evidence and extraction

- [Browser runner](../../packages/core/src/runtime/browser.ts) already scopes the Data Graph runtime
  through Effect's FiberRef. Extend this pattern to invocation scope inside Effect. Capture context
  explicitly when crossing a callback boundary. Separate top-level Effect runners create fresh scopes.
- [UnitOfWork](../../packages/core/src/runtime/server/unit-of-work.ts) derives scope identity from
  the current operation resource map. Extract its resource and Ref-cache behavior and mutation
  journal as a shared implementation, with configuration passed in by the host. Treat the existing
  [Atlas contract](../../atlas/items/model/unit-of-work.md) and server tests as preservation targets.
- Trace one real bound Operation through declaration, input validation and Ref materialization,
  policy/checks, nested execution, graph reads and commands, and outcome delivery. Follow transitive
  imports from the browser entry point. Operation and invocation context currently use Node
  AsyncLocalStorage, as do related governance and evidence modules. Extract only the shared
  execution path the pilot reaches. Keep Node context bridges and ingress at the host boundary.
- Preserve existing public server entry points and behavior. Compare a shared Effect context
  with a compatibility bridge for existing synchronous server accessors. Record which callers
  need the bridge and which can move to Effect-scoped access. Keep one owner for each invocation's
  UnitOfWork across the bridge.

## Pilot

Build a single-screen **Gratitude Journal**. Start an entry for today's date by answering
“¿Qué agradecés hoy?”. Add a second gratitude to that entry using the same text field.
The screen shows both in the order they were written. Reloading clears the journal.

- Model one Entity, `JournalEntry`, with an ID, a date, and an ordered list of gratitude texts.
- Expose two Domain Operations. `writeEntry({ date, text })` creates the entry with its first
  gratitude. `appendGratitude({ entry, text })` takes an `existingRef(JournalEntry)` and
  appends another gratitude. Both reject blank text. Use a fixed date in the parity scenario.
- Read the current entry from the graph. The screen needs the date, a text field, a save
  button, and the saved texts. AI, guided reflections, analytics, and social features are
  outside the pilot.

For the UnitOfWork proof, have `appendGratitude` call a nested bound Operation that reads the
existing texts through the same Ref resolver and execution identity before the write.
Instrument storage to verify a single lookup across the outer input materialization and nested
resolution. Execute the write through the existing graph Command path and refresh the UI
through the normal read path. The Node harness runs the same definitions and input contracts.

## Execution slices

1. Write the shared scenario against today's Node entry point. Capture its outcomes, Ref reuse,
   scope isolation, and mutation reports. Identify the first transitive Node dependency reached
   from a tentative browser composition entry point.
2. Extract shared UnitOfWork construction and lifecycle. Wire the Node adapter first and run
   the existing scope and transaction tests. Connect browser scope through Effect and verify
   cleanup and caller restoration on success, failure, and interruption.
3. Extract the binder/executor dependencies needed by the shared scenario. Bind the existing
   in-memory Data Graph in the browser and drive the same scenario there. Keep exports internal
   or example-scoped until the experiment shows what a public API needs.
4. Build and exercise the static example in a real browser. Record the import boundaries and
   the parity results. Update the Atlas UnitOfWork concept and runtime documentation with the
   behavior demonstrated by both hosts.

## Acceptance

- [ ] A built static page creates a dated entry and appends a second gratitude with zero API calls.
      Reload resets its data.
- [ ] The browser bundle reaches the full shared scenario without Node built-ins or shims for them.
- [ ] Both hosts run the same Operation definitions and produce matching success and validation
      outcomes, graph state, and mutation reporting for the shared scenario.
- [ ] Nested calls reuse one UnitOfWork and one eligible Ref lookup across an async boundary.
- [ ] Deterministically interleaved top-level invocations cannot see each other's scoped
      resources, Ref caches, or mutation journals.
- [ ] Child scope isolation and parent restoration hold, and unsupported transaction requests
      fail before running their effect. Existing Node transaction checks still pass.

## Evolution

Evaluate IndexedDB in a follow-up once the volatile pilot proves the execution boundary. Treat
persistence after reload, backup/recovery, and cross-device access as separate guarantees.
Defer auth, sync/conflict handling, durable tasks, and broad browser capability parity.
Capture the actual extraction seams and open compatibility questions before committing to a
public runtime API.

## Pilot evidence

The first scenario runs identical journal Effect bodies in Node's existing operation scope and
in a browser FiberRef scope. Both use the extracted UnitOfWork implementation and in-memory
Data Graph. It covers blank-input rejection, one lookup shared by nested reads, a fresh lookup
after the append, mutation reporting, and distinct top-level scopes.

The second scenario executes the same immediate Domain Operation declarations through the
existing Node runner and the browser pilot runner. Both automatically materialize
`existingRef` through the shared materializer and the schema's declared resolver.
Appending invokes a nested Domain Operation and performs one Ref lookup across both
operations. Missing participants produce `entity_not_found`. The Node test harness validates
schema input at its entry boundary before invoking the raw runner.

The interactive screen at `fixtures/gratitude-journal-parity/index.html` uses the same
declarations as the parity tests. Chrome verification saved three gratitudes through one
field, checked their order and blank-input feedback, and confirmed zero API calls and an
empty journal after reload in the original in-memory configuration.

The next revision adds an instrumented in-process Runtime Protocol transport shared by the
screen and Ontahí Devtools. Chrome showed the append in Activity and ran
`JournalEntry.many()` in the console against the same Data Graph. Diagnostics redact the
gratitude texts. The fixture uses workspace Devtools build output (`pnpm build:packages`).

The screen now seeds the in-memory provider from a versioned localStorage snapshot and saves
that snapshot after successful writes. Chrome verified that both notes survived a reload.
The parity harness still starts with an empty in-memory provider. This persistence is scoped
to one browser origin. IndexedDB and multi-tab coordination remain follow-ups.

The browser runner covers the immediate Effect subset and uses explicit mutation reporting.
Full server capability parity and mutation delivery remain pending.

The diary now lives under `examples/gratitude-journal`. The private
`@ontahi/runtime-browser` workspace package owns composition, default Ref resolution, the
in-process Runtime Protocol transport, and generic Entity row persistence. Core owns the
host-neutral UnitOfWork, declaration, and Ref materialization primitives. The legacy Core
browser Effect entry remains available for existing React consumers.

The localStorage adapter defaults to a versioned snapshot per application. Runtime per-Entity
overrides take precedence over Entity registration metadata and the adapter layout default.

The second persistence adapter uses IndexedDB. The journal switches by selecting the adapter
and retains its Entity schema and Operation declarations. Browser application initialization
awaits hydration and successful invocation responses await transaction completion.
Each adapter loads its own data.

The shared execution audit moved context resources and UnitOfWork into Core's runtime/common,
and portable Operation declaration and Ref handling into runtime/operation. Node retains its
AsyncLocalStorage runners, ingress, worker integration, and server View decoration.
The server tree still contains mixed modules such as domain-operations and operation execution.
Review those capabilities individually in follow-up work, preserving the host-specific integrations
while extracting behavior exercised on both hosts.
