# Durable Operation conformance

Durable Operation guarantees apply to a configured executor, Task Storage, and Event Runtime.
Reflection describes declared contracts and runtime capabilities. Conformance passes are evidence
from a particular configuration.

| Guarantee                              | Executable case                                                                                                                        | PostgreSQL worker                                                  | Vercel Workflow                                                                              | LangGraph                                                                                                |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Atomic admission                       | `atomic-admission` races equivalent starts and checks both policies after completion.                                                  | Covered                                                            | Controlled SDK pass                                                                          | Shared case passes with atomic Task Storage.                                                             |
| Approval and checkpoint recovery       | `approval-resumption` persists an approval wait and resumes the same Task through a new host.                                          | Covered                                                            | Controlled SDK pass and Local World restart proof                                            | Shared case passes across runtime instances.                                                             |
| Retained Event and duplicate callbacks | `retained-event-resumption` retains a matching Event while the worker is offline and verifies one continuation across competing hosts. | Covered                                                            | Controlled SDK pass                                                                          | Shared case passes. Two replacement workers resume once without observation using PostgreSQL and SQLite. |
| Ordered observation                    | `ordered-observation` subscribes before executing and checks the lifecycle across host recreation.                                     | Covered                                                            | Controlled SDK pass with ordered Task storage                                                | Shared case passes with one shared in-memory Task Storage.                                               |
| Expired claim fencing                  | `expired-claim-fencing` recovers while the earlier attempt is held and proves its stale result cannot overwrite the new result.        | Covered                                                            | Adapter does not expose claim fencing                                                        | A two-host probe verifies takeover and rejects the first worker’s late result.                           |
| Running cancellation                   | `running-cancellation` revokes the claim, checks the terminal state, and preserves ambiguous admission.                                | Covered                                                            | Controlled SDK pass with conditional Task storage                                            | Two-host test verifies cancellation, late-write fencing, and ambiguous readmission.                      |
| External-effect reconciliation         | Seven cases check recovery, authoritative absence, ambiguous outcomes, and restart after a lost response.                              | Covered                                                            | Six controlled SDK cases pass. In-flight restart passes in Local World.                      | All seven shared cases pass, including ambiguous readmission.                                            |
| One-shot timer                         | Replace the worker during a persisted wait. Resume the same run from the saved state when due.                                         | Two workers skip early execution and recover the due continuation. | Local World process kill and restart with native Workflow sleep.                             | Process kill and restart with PostgreSQL, SQLite, and `runTimersOnce()`.                                 |
| Event or deadline                      | A retained pre-deadline Event or the deadline claims one continuation. Later deliveries do not resume it again.                        | Competing workers verify both outcomes.                            | Local World process kill and restart with a file-backed Event source. Both outcomes covered. | Process kill and restart with the PostgreSQL deadline poller. Both outcomes covered.                     |
| Provider-idempotent retry backoff      | Replace the worker during backoff. Preserve the run, provider key, and attempt budget through success or exhaustion.                   | PostgreSQL integration covers both outcomes.                       | Local World process kill and restart covers both outcomes.                                   | Process kill and restart with PostgreSQL and SQLite covers both outcomes.                                |

Use `durableOperationConformanceCases` and `verifyDurableOperationConformance` from
`@ontahi/core/runtime/server/tasks`. Register each case as its own test with isolated persistent
state. The harness opens independent hosts against that state and drives the real executor to its
next persisted boundary. Supply Event publishing, claim expiry, or cancellation only for the
cases that use those capabilities. Run the existing `taskReconciliationCases` with
`verifyTaskReconciliationConformance` for the external-effect group.

The timer, Event deadline, and backoff rows summarize adapter-specific integration tests
described below.

A case that was not run has no conformance result. A configuration that rejects a feature can
record that behavior explicitly. The suite measures durable Task continuation. A provider
request already in flight can still commit after cancellation or lease loss and needs its own
idempotency or reconciliation contract.

The PostgreSQL Task integration suite is the first persistent reference. The in-memory fixture
also exercises admission and approval through independent runtime instances sharing memory.
The PostgreSQL worker renews its lease during execution. Two independent processes verify that
a long step stays exclusive beyond the original deadline and that a replacement worker resumes
the same run after a real process kill. Scheduling and other follow-ups are tracked in
[153g](../plans/backlog/153g-durable-runtime-follow-ups.md) and
[132a](../plans/backlog/132a-durable-replacement-and-queueing.md).

The Vercel tests execute the actual Ontahí runtime and executor with a controlled Workflow SDK
and in-memory fixture stores. They verify adapter behavior at the SDK boundary. Recovery after a crash between Task admission and Workflow submission remains unverified. An ambiguous submission retains the admission key for reconciliation.

For runtime configuration, see the [developer guide](developers/02-core-concepts/09-durable-operations.md).

Vercel uses `observeSnapshots` for ordered observation and `updateIfStatus` for fenced
cancellation. PostgreSQL Task Storage supplies both when the updated Task schema is applied.
The PostgreSQL integration tests also exercise journal order and a rejected late write for a
Vercel-tagged run. The existing Event-wait cancellation path owns subscription cleanup.

### Vercel Workflow worker crash

The Local World integration test compiles real Workflow DevKit handlers and runs them in a
separate Node process. It waits for both a persisted Ontahí checkpoint and a registered Workflow
hook, kills the process with `SIGKILL`, and starts a new process using the same storage
directories. Resuming the original hook completes the original Workflow run and Ontahí Task run.
The result identifies both processes, and the fixture fails if the original checkpoint-writing
step replays or if the executor initializes a fresh Task state.

Run the proof after building Core and the Vercel adapter.

```sh
pnpm --filter @ontahi/core build
pnpm --filter @ontahi/runtime-vercel-workflows build
pnpm --filter @ontahi/runtime-vercel-workflows test src/worker-restart.integration.test.ts
```

A second case resumes the hook before killing the worker. An independent HTTP provider commits
the customer and keeps the response open. The restarted Local World retries the interrupted
Workflow step. The Ontahí executor reads the prepared effect from its checkpoint, recovers the
customer by external reference, and completes the original run with one provider write.

Both adapter proofs use actual Workflow DevKit processes and the Local World backend.

A synthetic probe on the managed Vercel backend persisted a Workflow step result and killed the
Node process with `SIGKILL` in the following step. Vercel recorded the process exit, then the
original Workflow run completed on attempt 2 with the persisted checkpoint. The hosted probe
exercises the Workflow engine and its managed backend. The adapter and HTTP provider are exercised
by the Local World tests above.

With `submissionRecovery: true` and PostgreSQL Task Storage, the Vercel adapter can recover its
recorded Workflow submission through the host worker's `runSubmissionsOnce(taskIds)` loop.
The opt-in Local World integration kills the original process before provider creation and
after queue acceptance. A replacement worker finds the journal without snapshot observation
or readmission. Both runs complete with the original Task and Workflow IDs and a single
`run_created` event. The lost queue response case also releases the original delivery and
checks the continuation audit contains one execution.

```sh
pnpm --filter @ontahi/runtime-vercel-workflows... --filter @ontahi/postgres... build
ONTAHI_VERCEL_DOCKER_LEASE_PROOF=1 pnpm --filter @ontahi/runtime-vercel-workflows test \
  src/worker-restart.integration.test.ts -t 'recovers the PostgreSQL journal automatically'
```

The PostgreSQL integration suite also verifies a one-shot timer outside the shared adapter
suite. The first worker commits the wait and shuts down. A second worker skips the run
before its deadline and resumes the same run from the saved continuation once due.
Two additional cases race workers after an Event wait's deadline. A retained occurrence
timestamped before the deadline wins even when both workers poll late. If only a late
occurrence exists, one worker resumes the same run without the Event. Further occurrences
do not resume either run again.
The provider-idempotent retry cases restart the worker during backoff. One case completes and
the other exhausts the budget. Both reuse the original run and provider key and make exactly
the two attempts allowed by the persisted policy.

A controlled Vercel executor test persists a one-shot timer, recreates the executor, and
resumes the same Task from its saved state. Timer waits require a Task Storage with conditional updates and atomic timer claims by identity so overlapping executors cannot claim the same wake or replace a later wait. Both executor instances use the same absolute
Workflow sleep deadline. The test releases the original sleep late and verifies that the
continuation runs once. The Local World process fixture uses the adapter's timer checkpoint
transitions and the native Workflow sleep. It kills the first process after Local World
records the pending wait, then verifies the same Workflow run and Task run complete from
the saved checkpoint. The continuation log contains one execution in the replacement process.

Vercel also supports `onTimeout: 'continue'` for a retained Event wait. The Task Storage
claim selects one continuation. A matching retained Event visible to the delivery poll wins
when its timestamp strictly precedes the deadline. Otherwise, an expired wait resumes with no
Event. The Local World fixture uses native Workflow polling delays and a file-backed Event
source to exercise both outcomes after killing the first worker. Both runs keep their Workflow
and Ontahí identities, ignore subsequent Events, and record one continuation in the replacement
process. The adapter uses a conditional Task Storage write to select the winner when Event
delivery and Task Storage are separate services.

The same Local World fixture composes Core's provider-idempotent retry with the native timer.
It kills the worker after the checkpoint records the next logical attempt and the Workflow
records the pending sleep. The replacement worker uses the same Workflow run, Task run, and
provider key, and starts the second attempt at or after the stored deadline. One case succeeds
and the other exhausts the two-attempt budget, with two provider calls in each case.

### LangGraph adapter baseline

One-shot Task timers can be driven by a host worker calling `runTimersOnce()` with registered
Task definitions and PostgreSQL Task Storage. PostgreSQL supplies due eligibility. The worker
atomically claims the discovered timer identity and recovers from the persisted continuation
under the LangGraph execution lease. The process proof kills the original worker, reopens the
SQLite checkpointer, and completes the same run without reading or observing its runtime snapshot.

The same polling entry point drives opt-in Event deadlines. In two additional restart cases
the replacement worker polls after the deadline. A retained matching Event timestamped before
the deadline resumes the saved continuation with the Event. When only a late occurrence is
available, the same run resumes without an Event. Each continuation records one execution. The PostgreSQL deadline poller shares the Event writer lock with ingestion until the Task transition commits.

The retry cases kill the worker after the backoff checkpoint commits. The replacement polls
the timer and runs the second attempt with the original provider key and persisted budget.
One case succeeds and the other exhausts the budget. The provider audit records exactly two
calls in each case.

The shared cases run the real LangGraph executor with independent runtime instances sharing
one in-memory Task Storage and one LangGraph `MemorySaver`. The observation case exercises
the projection shared by those instances. The existing SQLite test independently reopens
the checkpoint database and resumes an interaction. The reconciliation host-recreation case
starts another runtime while the first attempt is suspended. It does not kill a process.

LangGraph uses atomic Task Storage admission for explicit execution. Equivalent starts share
the admitted run and only the creator launches execution. A failed lookup, an inconclusive
lookup, and a retry whose response times out preserve both `task_effect_outcome_ambiguous`
and the prepared checkpoint. In each case the shared suite starts again with the same key,
checks that the original run reports `reconciliation-required`, and verifies that no
additional provider write occurred.

LangGraph acquires an execution lease when Task Storage provides conditional writes. The
lease defaults to 60 seconds and can be configured with `executionLeaseMs`. A second runtime
can reclaim the same Ontahí run after expiry. It uses a new LangGraph thread so the original
worker cannot replace the recovery worker's provider checkpoints. The new thread starts from
the authoritative Task checkpoint. Conditional writes guard Task progress, checkpoints, and
terminal state against the runtime reference and the lease deadline. The two-host test holds
the first execution, expires its persisted lease, completes from the second worker, and
releases the first to verify that its late result is rejected. A PostgreSQL test checks the
storage predicate before and after takeover.

Active-run cancellation atomically revokes the lease and records a terminal Task snapshot.
The held-worker test verifies that its late result is discarded and that a repeat of the
admission key returns the cancelled run with `reconciliation-required`. Cancellation before
execution starts leaves the admission key available for another run. A call already in flight
can still have external effects.

A live worker renews its lease about every third of the configured duration while the graph
invocation is active. Renewal uses the same storage fence as execution writes and stops when
the invocation settles or the lease is lost. A held-step test crosses the original deadline,
checks that the owner is unchanged, and verifies that a competing runtime does not execute
the checkpoint.

LangGraph persists Event waits in Task Storage and uses the configured durable Event Runtime
for retained delivery. Workers can call `runEventsOnce()` for ordinary retained waits
independently of snapshot reads and active observation. Waits with `onTimeout: 'continue'`
require `runTimersOnce()`. On a match,
Task Storage claims the waiting checkpoint atomically. The worker settles the retained
delivery before resuming from the claimed checkpoint under its execution lease. The shared
case accepts a matching callback while no host is polling and verifies one continuation
even when two hosts compete and a duplicate callback is present. Adapter tests also cover
observation, cancellation, and timeout.

Storage without conditional writes retains the original execution behavior and does not
support LangGraph Event waits or active-run cancellation.

The process-restart test uses PostgreSQL for both Task Storage and retained Event delivery,
and a file-backed SQLite saver for LangGraph. It kills the first worker with `SIGKILL`
after the wait and provider checkpoint are durable. Two replacement processes reopen the
SQLite checkpoint and start polling without inspecting or observing the run. The test then
ingests an unrelated callback and two matching callbacks. Both workers see the original
run complete in Task Storage, and the PostgreSQL audit table records one continuation. A
separate case recovers a continuation whose Event claim committed before any worker launched it.

Run the suite after building the workspace packages. The restart test starts a disposable
PostgreSQL container by default and also accepts `ONTAHI_POSTGRES_TEST_URL`.

```sh
pnpm --filter @ontahi/runtime-langgraph rebuild better-sqlite3
pnpm --filter @ontahi/runtime-langgraph... build
pnpm --filter @ontahi/runtime-langgraph test
```

## Browser checkpoint executor

The Chromium SharedWorker proof covers atomic admission, ordered Task observation,
expired-lease takeover and fencing, active cancellation, Interaction response, retained Event
resumption, one-shot timer, Event versus deadline, persisted retry backoff and external-reference
reconciliation. The browser tests use the cases described in this document as an acceptance
baseline and exercise browser lifecycle through real IndexedDB and replacement SharedWorkers.
The Journal additionally verifies one graph effect after reopening.

The external-effect case uses a separate HTTP provider fixture. It confirms recovery after a
lost reply and a terminal ambiguous outcome when lookup cannot establish what happened.
The browser proves recovery on host activation with retained local storage. Provider-specific
retention, generic Event subscription delivery and eviction recovery have separate requirements.
See [142.4](../plans/done/142k-browser-local-durable-operation-recovery.md).
