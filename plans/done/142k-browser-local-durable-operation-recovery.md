# 142k. Browser-local Durable Operation Recovery

Status: done

Canonical ID: `ontahi://plans/142k-browser-local-durable-operation-recovery`

Parent plan: [142h. Distributed Execution Topologies](../backlog/142h-distributed-execution-topologies.md)

Related plan: [142i. MessagePort And SharedWorker Browser Runtime](../done/142i-messageport-and-sharedworker-browser-runtime.md)

Roadmap position: **142.4**

## Objective and closure criterion

**Objective.** Recover one checkpointed Operation when the journal reopens.

**Closure.** A run survives termination, resumes from its saved checkpoint, and completes without duplicating committed effects.

## Summary

Investigate restartable browser-local Operations with IndexedDB-backed run state and checkpoints.
Distinguish execution independent of one tab, observation from several tabs, persistence after all
tabs close, recovery when the application reopens, and continuous background execution. The first
credible target is checkpoint recovery, not a promise that browsers execute indefinitely without
clients.

## Architecture

```mermaid
flowchart LR
    UI["Journal tab"] --> R["Browser Runtime"]
    R --> G["Data Graph · JournalEntry"]
    R --> T["Durable execution · run claim and checkpoints"]
    G --> DB[("IndexedDB · Entity rows")]
    T --> State[("IndexedDB · run and checkpoint state")]
```

The storage labels show logical responsibilities. The experiment determines whether both can
commit together.

## Proposed Form

```mermaid
sequenceDiagram
    participant A as Tab A
    participant W as Browser Runtime
    participant DB as IndexedDB
    participant B as Reopened Tab
    A->>W: start resumable Operation
    W->>DB: persist run + checkpoint 40%
    A--xW: all clients close
    B->>W: reopen application
    W->>DB: claim pending run at 40%
    W->>DB: advance checkpoint and commit result
    W-->>B: completed
```

## Scope

1. Select one deterministic, resumable Gratitude Journal task with meaningful progress.
2. Compare the existing Durable Operation contracts with browser lifecycle and IndexedDB
   transaction guarantees.
3. Define run identity, checkpoint persistence, exclusive claim, duplicate prevention, resume,
   cancellation, and observation after reconnect.
4. Prove recovery after worker termination and application reopening.
5. Record browser storage eviction and lifecycle limits.

## Non-Goals

1. Do not block Node worker placement on this plan.
2. Do not promise unrestricted execution after every tab closes.
3. Do not claim exactly-once execution or atomic domain/checkpoint commit without adapter evidence.
4. Do not add cross-device synchronization or distributed conflict resolution.

## Verification

- [x] A run and checkpoint survive termination of every client and worker.
- [x] Reopening resumes one pending run in the single-owner SharedWorker without duplicating the graph effect.
- [x] Run lifecycle is observable in Devtools before closing and after reconnecting.
- [x] Cancellation and stale/exclusive claims have explicit outcomes.
- [x] IndexedDB atomicity and eviction limitations are documented and tested where controllable.
- [x] Reused Durable Operation semantics are distinguished from browser-specific concessions.

## First checkpoint: IndexedDB transaction evidence

Run `node examples/gratitude-journal/test/durable-indexed-db.mjs` with Playwright Chromium
installed. The isolated fixture commits a checkpoint, closes Chromium, and reopens the same
profile. Two concurrent requests compete to claim the same record. One wins, and the old token cannot
publish. An explicit abort after both writes rolls back the run transition and the summary.
A retry commits both, and another reopen observes one completed run and one summary.

The fixture exercises native IndexedDB transactions across two object stores. Its claim
token and summary store are test data. The production Journal snapshot adapter and Durable
Operation executor still need integration. In particular, the existing executor imports
Node's async execution context through `runtime/server/context.ts`.

Next, identify the smallest browser-safe executor seam and reuse the current Durable
Operation contract for a Journal summary Operation. Wire the real Task Storage and Journal
write to the transaction boundary or prove safe replay across their commits. Compare
against the existing Node recovery case and expose the same run through Runtime Protocol.

Defer [WASM](../research/142m-webassembly-portable-execution-targets.md) and unification of
Task Storage with graph storage. Record which atomic conditional transitions can also
serve domain Operations. Revisit generalization when a domain Operation outside Tasks
requires the same guarantee.

### Execution context seam

Task execution now provides the operation context as a scoped Effect service. The Node
executor also binds its existing async-local context at the execution boundary for legacy
synchronous readers. The service can travel with an Effect program and is constructed by
the host for each run. Checkpoints persist run identity and continuation state. A host
reconstructs the execution context when it resumes the run.

The Node regression runs two Tasks concurrently against shared storage, including a
checkpoint resumed through a replacement host. The Effect service is verified across a fiber
synchronization boundary. A regression reproduced the Node async-local getter reading the
waking run after synchronization. The Node executor now rebinds its async-local context when
Effect schedules its work. The regression checks both context readers and UnitOfWork identity.
Browser integration still needs an executor
path that can bind graph operations and UnitOfWork without the Node-specific context module.

### SharedWorker checkpoint execution

The Chromium fixture now bundles the same checkpoint-step interpreter used by the Node executor
into a SharedWorker. The summary step is a Task definition, reads the Effect execution context
after yielding, and runs outside the IndexedDB transaction. Completion rechecks the claim
inside the transaction before writing both stores. The test closes and reopens Chromium with
the same profile, retries a rolled-back completion and observes one summary.

This verifies shared checkpoint interpretation and the persistence seam in a real browser.
The production Journal still needs Task admission, recovery scheduling on connect, a
`TaskStorage` binding, and graph/UnitOfWork integration. The fixture's summary store and
message handler are test-only.

### Journal application checkpoint

The IndexedDB SharedWorker admits `JournalSummary.generate` through Runtime Protocol, stores
the summary checkpoint, and resumes unfinished runs when the runtime reopens. The portable step
interpreter produces the result. A runtime-owned graph Operation publishes it through the
Journal host's UnitOfWork. The run ID is the summary Entity ID. Task and graph writes use
separate commits, so replay after publication is idempotent by Entity identity. Devtools uses
`runtime.activity` to inspect the persisted run across sessions.

The Journal pilot has one executor owner and an example-scoped run store. The storage fixture
separately exercises competing claims and stale-write rejection. Generic IndexedDB
`TaskStorage` conformance, cross-owner leases, cancellation and retention are remaining
follow-ups. This checkpoint does not establish parity for every durable feature.

Run the Journal browser proof after building the example with
`node examples/gratitude-journal/test/sqlite-opfs.mjs --indexed-db --shared-worker --durable`.
The test closes Chromium after admission and reopens the same profile. It also recreates
the persisted state after a successful graph write with a missing completion write, and
verifies replay completes the original run with one summary.

## Remaining browser runtime checkpoints

The Journal recovery pilot is the first checkpoint of 142.4. Continue this plan before taking
142.5 as the next implementation track. Use the
[shared conformance matrix](../../docs/durable-operation-conformance.md) as the acceptance
baseline for the browser host. Record browser lifecycle and deployment limits per guarantee.

### 142.4.1 Reusable browser executor and Task Storage

**Objective.** Compose a browser executor and IndexedDB `TaskStorage` through the existing
Durable Operation contract, using browser-safe execution context and UnitOfWork integration.

**Closure.** The Journal uses that composition in place of its example-scoped store and scheduler.
Atomic admission, observation across host replacement, competing claims, stale-write fencing and
cancellation pass with real IndexedDB in a browser.

### 142.4.2 Durable waits and recovery

**Objective.** Resume persisted Interactions, timers, retained Events and retry backoff through
the same browser runtime.

**Closure.** The existing conformance cases run for Interaction and Event resumption, Event versus
deadline, and retry budget preservation. An overdue continuation is recovered on the next eligible
host activation. Document what the browser can execute while suspended or closed.

### 142.4.3 Effects and capability evidence

**Objective.** Verify graph publication and external-effect recovery using the shared durable
contracts, and expose supported capabilities through runtime reflection.

**Closure.** Record browser conformance results for idempotent graph effects and external-effect
reconciliation. Document storage eviction, authority on resume, and unsupported configurations with
their explicit outcomes. Keep WASM and Task Storage unification in their separate research tracks.

#### IndexedDB storage checkpoint

`createIndexedDbTaskStorage({ namespace })` binds the existing Task Storage contract to a
dedicated IndexedDB database. A read-write transaction owns each admission decision and each
conditional run update. The browser proof uses two independent named SharedWorkers and a
persistent Chromium profile to check admission, takeover, stale-write rejection and durable
cancellation state. This proves the storage transitions. Executor cancellation, ordered
observation and wiring the Journal to the reusable executor remain in 142.4.1.

The Journal now uses the reusable IndexedDB Task Storage for its checkpoints and Activity
records. It imports runs from the pilot store by stable ID and preserves existing graph
effects during replay. The Journal's SharedWorker still owns scheduling for this example.
The next boundary is the reusable executor and its lifecycle guarantees.

#### SharedWorker executor checkpoint

The Journal composes `createBrowserCheckpointExecutor` with IndexedDB Task Storage and supplies
its graph publication callback. The executor interprets persisted checkpoints, scopes context
and telemetry to the run, and owns checkpoint transitions. It supports continuing and
completing explicit steps. Interactions, timers and Events remain in 142.4.2.

The owning executor can interrupt a running Effect and persists cancellation before publication.
Once the host starts publication, the attempt owns completion or recovery and cancellation
returns false. The Chromium storage proof exercises active interruption in a real SharedWorker.
The Journal's production browser proof still covers restart, Activity and replay by run ID.

#### 142.4.1 closure evidence

The browser executor acquires a renewable IndexedDB lease before running a checkpoint.
Conditional writes verify the live token. A replacement can take over after expiry, and an
old attempt cannot publish a new checkpoint or final Task state. Before publication, the live owner writes a publication marker into its runtime reference.
Replacement owners keep the marker and decline cancellation of a possibly committed effect.
Publication remains idempotent by run identity for ambiguous outcomes. A transient renewal
failure schedules one reacquisition of the same run.

IndexedDB records public Task snapshots in the same transaction as each change. Reconnecting
observers replay those snapshots by per-run sequence and then tail new records. Internal lease
renewals do not add public snapshots. Existing databases get a baseline for each projectable run. A legacy row that fails projection
stays available for recovery without blocking the rest of the database.

The real Chromium proof holds a lease through renewal, closes the original browser, and races
two replacement SharedWorkers against the same persisted run. An observer reads the ordered
history during the takeover and another reads the same history after reopening. Atomic
admission, cancelled and stale writes, active interruption, and the production Journal recovery
proof together close 142.4.1. Ordered observation here is the executor's Task snapshot stream.
The Journal Activity view continues to show the current runtime projection.

Continue with 142.4.2 for durable waits. Bound observation retention before using the journal
for indefinitely running workloads.

Once a browser database upgrades to v2, the previous host build that explicitly opens v1
will reject that database. Recover in place by rolling forward to a v2-compatible build.
Keep the database and its checkpoints during rollback or recovery.

#### 142.4.2 one-shot timer checkpoint

The browser executor persists a timer deadline and its continuation together, enters
`waiting`, and releases its execution lease. On an eligible host, the executor waits
until the deadline and then atomically claims the run, consumes the timer, and changes
the state to `running` with the continuation checkpoint.

The Chromium proof closes the browser with the timer parked, reopens the same profile
after the deadline, and races two replacement SharedWorkers. The same run publishes once.
Its persisted observation history is queued, running, waiting, running, completed.
A browser that is closed or suspended can delay the wake until the next eligible activation.
See the deadline and retry closure evidence below.

#### 142.4.2 Interaction checkpoint

The browser executor persists an Interaction and its continuation in the waiting checkpoint.
The host supplies the authorization decision for responses. The executor validates the response
against the pending Interaction, then commits the response and the transition to running together.
The conditional write fences competing responses against the previous wait and lease reference.

The Chromium proof parks an approval, closes and reopens the browser, and checks that a denied
responder leaves the run waiting. Two authorized workers then race to answer. One response is
accepted and the original run publishes once. This proof exercises the executor API with IndexedDB.
Application transport and UI can supply the host-specific authorizer and response entry point.

#### 142.4.2 Retained Event checkpoint

IndexedDB Task Storage v3 retains accepted Event occurrences by identity, version and
correlation. The browser executor parks a registered Event wait, releases its lease and
polls that store. Finding the first matching occurrence and persisting it with the
continuation are one transaction. The next execution lease can resume a committed
continuation after either host exits.

The Chromium fixture closes the original browser while the run waits. An ingress-only
worker stores an unrelated occurrence and a matching one, retries acceptance with the
same occurrence ID, then closes. Two replacement workers resume the original run once.
The unrelated occurrence does not match, and a repeat acceptance keeps the original
occurrence and timestamp.

The retained Event store serves browser Task waits. An application supplies the Event
declarations and trusted ingress. Durable subscriptions, delivery acknowledgement and
bounded retention are outside this storage adapter. After a database upgrades to v3, recovery uses a v3-compatible build and preserves the
existing IndexedDB database.

#### 142.4.2 closure evidence

An Event wait with a continuation deadline makes one decision in the same IndexedDB
transaction that saves the continuation. A matching occurrence accepted before the
deadline wins even if a replacement wakes late. An occurrence at or after the deadline
does not qualify. A wait configured to fail on timeout records a terminal failure.
The browser decides from its persisted state when an eligible host runs.

The browser retry proof uses the same logical attempt and backoff policy as the Node
provider-idempotent Task effect. It persists the next attempt, budget and provider key
together with the timer. After reopening, one run succeeds with its original key on
attempt two and another records terminal exhaustion. The fixture uses a simulated
provider. External-effect reconciliation and capability reflection belong to 142.4.3.

The Chromium proof covers timers, authorized Interaction responses, retained Events,
Event versus deadline, and retry backoff across browser shutdown. This closes 142.4.2
for the explicit checkpoint executor. Deployments that need execution while a browser
is closed still need a host that can wake independently.

#### 142.4.3 closure evidence

The Chromium proof talks to a separate HTTP provider fixture. It stores two external effects
and holds their responses while Chromium closes. For the original run with an authoritative
lookup, the replacement host completes from the committed receipt without sending another write.
For an inconclusive lookup, the run stops with `task_effect_outcome_ambiguous` and retains
its reference. Reopening again leaves that run available for reconciliation without dispatching
another write. A host that denies execution authority at resume sends no provider request.

The checkpoint executor exposes its configured capabilities, and Journal SharedWorker
Activity includes them through Runtime Protocol. Ordered Task observation requires a storage
stream. Event waits and Interaction responses require their respective bindings. Authority
revalidation requires the host to supply trusted policy. The local Journal does not infer
authority from persisted Task input. A provider binding must classify absence authoritatively
and keep a stable reference, especially after a lost reply.

The browser can recover only state still present in its origin's IndexedDB. Clearing site data,
using a different profile, or browser storage eviction can remove that state. Hosts that need
recovery after loss of local data or execution while the browser is closed require independent
durable storage or a live executor. Browser coverage here uses Chromium and a local provider
fixture. Provider-specific guarantees and a complete subscription delivery surface remain
capability-specific follow-ups.

This closes 142.4 for the explicit browser checkpoint executor. The Journal verifies graph
replay after a lost Task completion write. The HTTP fixture verifies external reconciliation
and the fail-closed outcome when the provider cannot confirm the write.
