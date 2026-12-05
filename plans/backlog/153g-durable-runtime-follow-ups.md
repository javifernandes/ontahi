# 153g. Durable Runtime Follow-ups

Status: backlog

Canonical ID: `ontahi://plans/153g-durable-runtime-follow-ups`

Parent: [153f. Queue-Backed Task Runtime](../done/153f-queue-backed-task-runtime.md)

The current Durable Operation contract has executable evidence across PostgreSQL, Vercel Workflow,
and LangGraph. Each follow-up needs its own host scenario and evidence in the
[conformance matrix](../../docs/durable-operation-conformance.md).

- Define distinct retry eligibility, backoff, and exhaustion for reads, idempotent commands,
  and non-idempotent effects. Specify how persisted Interaction responses and timer wake-ups
  consume or preserve an attempt budget across worker recovery. Extend the
  [Operation retry contract](../done/162-operation-execution-resilience.md).
- Specify timed scheduling and wake-up semantics before adding delayed dispatch or dead-letter
  behavior. The first slice is described below. Parent and child run coordination needs its own
  semantics.
- Verify Ontahí external-effect reconciliation against a managed deployment if that evidence
  is needed beyond the Local World proof. The managed PostgreSQL submission recovery below
  covers queue acknowledgment loss and delayed delivery.
- Compare an additional execution engine or broker only when a host requires a distinct guarantee.
  DBOS, Restate, and Temporal are engine candidates. RabbitMQ, Redis/BullMQ, and NATS JetStream
  are transport candidates. Any candidate must pass the shared contract for the guarantees it
  advertises.

PostgreSQL worker lease renewal, crash recovery, and polling loop shutdown are covered by the [worker integration suite](../../packages/postgres/src/tasks/postgres-task-storage.integration.test.ts).

[132a](132a-durable-replacement-and-queueing.md) owns replacement and queue-after-current
admission policies.

## Shipped slices

- PostgreSQL, Vercel Workflow (Local World), and LangGraph have restart evidence for one-shot
  timers, Event-or-deadline waits, and provider-idempotent retries with the original key and
  budget. See the [conformance matrix](../../docs/durable-operation-conformance.md).
- LangGraph workers can poll ordinary retained Event waits with `runEventsOnce()`.
  The PostgreSQL and SQLite restart test starts two replacement workers before Event
  ingress, sends an unrelated callback and duplicate matching callbacks, and verifies one
  continuation of the original run without observers. A second case covers recovery after
  the Event claim commits and before execution launches.
- The [BookOps invitation proof](https://github.com/javifernandes/bookops/pull/536) exercised
  worker replacement during retry and ambiguity after a lost provider response.

## Vercel admission crash probe

The [Local World integration](../../packages/runtime-vercel-workflows/src/worker-restart.integration.test.ts)
uses a fresh client process for readmission after `SIGKILL` and counts actual Local World runs.

- After Task admission commits and before Workflow submission, two equivalent starts both return
  the original queued Task. Local World still has zero runs. The adapter does not dispatch it.
- After Local World persists `run_created` and executes the Workflow through its hook, the probe
  kills the caller with the create response withheld. Two equivalent starts return the original
  Task and Local World still has one Workflow. The Task has no provider run ID. Delivering the
  retained fixture hook separately allows that Workflow to complete the original Task, with
  the provider reference still missing.

The follow-up needs a recoverable submission identity or provider-supported lookup. A durable
pending flag alone cannot establish whether a previous dispatch committed. A blind resubmission
can create a second provider run. The SDK version in the probe generates a new run ID for each
public `start()` call.

### Recover with the SDK's original ID in Local World

The SDK's `start()` accepts a World override. Its public options have no caller-supplied
run ID. The probe journals the SDK-generated ID and its original create and queue arguments
before forwarding either World call. A fresh process then drives an explicit recovery action:

- When Task admission is the only durable record and submission has yet to begin, start
  Workflow for the original Task reference and record the generated submission.
- When the journal exists and `getRun(id).exists` returns false in Local World, forward the
  recorded create and queue calls with their original ID. The run counts go from zero to one.
- When Local World has accepted that ID, attach it to the original Task. The provider run
  count stays at one through recovery and completion.
- A pending submission without a recorded ID remains ambiguous. The recovery action rejects it.

The integration starts two replacement processes that share the file-backed journal and
Local World storage. The first holds the submission claim until the other has attempted
recovery and reported contention. The claim covers discovery, dispatch or linkage, and the
Task's provider-reference write. The contender rereads that reference and returns the same
Task and Workflow identities. When the send never happened, the provider run count goes
from zero to one. After acceptance with a lost response, the count stays at one. Both
cases complete the original Task, and the fixture also covers admission before any journal exists.

The claim uses an exclusive loopback listener that the operating system releases on process
death. The takeover cases wait for the second process to report contention, then kill the
claim holder either before it sends to Local World or after the Workflow parks on its hook
and before the Task has its provider reference. The same contender takes the claim. It
dispatches the recorded ID in the first case and links the existing ID in the second.
Both cases verify one Workflow and completion of the original Task.

### PostgreSQL lease across isolated dispatchers

An opt-in proof starts the replacement dispatchers in separate Node containers with distinct
hostnames and network namespaces. The lease is keyed by Task identity in PostgreSQL 17.
The owner renews against the database clock. The contender sees the live lease, then waits
for the recorded expiry after the owner exits with SIGKILL. The acquired timestamp is at or
after that expiry.

The test kills the owner before dispatch and again in a separate case after Local World
accepts the Workflow, before the provider-reference write. The successor dispatches or links
the recorded ID, respectively. Both finish the same Task with one provider Workflow.
The containers share the Local World data and staged submission files through a bind mount.
The current probe keeps Task state and the lease in PostgreSQL Task Storage.

The same fixture freezes the original owner's container while it remains alive. In one case
it pauses after finding no Workflow and before dispatch. In the other it pauses after
acceptance and before linking. After the lease expires the successor links the original Task
to the single Workflow. When the owner resumes, its old lease token fails the check before
the pending dispatch or linkage and the Task's persisted snapshot is unchanged.

Two further cases put a real HTTP request in flight through a fixture endpoint backed by Local
World. They pause the owner while the provider holds the request or its response. If the
successor dispatches first, the late create receives an entity conflict for the same Workflow
ID. If the provider accepted and enqueued the first request, the successor links it and the
late request returns success. In both cases Local World records one run and one
`run_created` event. The old lease fences the late enqueue or linkage, the Task snapshot
stays unchanged after the late reply, and the original Task completes.

The create-to-enqueue case kills the lease holder after Local World persists `run_created`
and before the first enqueue call. The successor is already running as a dispatcher and
does not invoke Local World's startup recovery. After the lease expires it finds the recorded
Workflow in `pending`, enqueues its original arguments, and links it to the original Task.
The workflow reaches its hook and completes. Local World records one run and one
`run_created` event.

The lost-enqueue-acknowledgment case holds the first real Local World HTTP delivery on
the receiving container, before its Workflow handler runs. The enqueue operation succeeds,
but the dispatcher dies before it can return the acknowledgment. The Workflow remains
`pending`. After lease expiry the successor sends the recorded queue arguments for
the same Workflow ID. Once that delivery reaches the hook, the fixture releases the
first delivery into the actual handler, then resumes the hook. The audit records one
continuation of the original Task. Local World records one Workflow and one
`run_created` event.

The held delivery models a previously accepted message still able to arrive. It does not
establish persistence guarantees for Local World's queue across a host restart. Managed
queue behavior is exercised in the separate preview below.

Run the proof with Docker, the workspace dependencies installed, and the adapter built.

```sh
pnpm --filter @ontahi/runtime-vercel-workflows... --filter @ontahi/postgres... build
ONTAHI_VERCEL_DOCKER_LEASE_PROOF=1 pnpm --filter @ontahi/runtime-vercel-workflows test \
  src/worker-restart.integration.test.ts -t 'takes over a PostgreSQL'
```

### Managed Vercel lost-enqueue-acknowledgment proof

The [preview probe](../../packages/runtime-vercel-workflows/test/fixtures/managed-queue-ack/README.md)
ran on the dedicated Vercel project. The first dispatcher recorded the SDK-generated identity,
created the Workflow, and sent a managed queue message with a 70-second delay. The API
deliberately withheld the successful enqueue receipt from the caller. The second dispatcher
reused the original Task admission, observed the Workflow in `pending`, and enqueued it with
the same Workflow ID. The initial empty run listing caught up before the recovery invocation.

The managed run completed from the replacement delivery. In this isolated deployment, the flow
handler logged another invocation 70.174 seconds after the first enqueue acknowledgment, consistent
with the original delivery. The handler log did not expose its queue message ID. The history
and result were identical after that delivery window. There was one Workflow, one
`run_created`, one `step_started`, and one `step_completed`, with the original Task identity.

Evidence is on [Vercel deployment dpl_9m8DzEpQEuP2D2HFRuaahK5uqteg](https://vercel.com/javierfernandes-projects/ontahi-workflow-crash-probe/9m8DzEpQEuP2D2HFRuaahK5uqteg)
under Workflow `wrun_01M93MZGJQZA6A8YWE16HARX4N`. Both dispatcher processes used the
file-backed Task fixture.

### Atomic attachment in PostgreSQL Task Storage

The Vercel adapter can opt into submission leases with `submissionLeaseMs`. The coordinator
stores the lease on the Task runtime reference. PostgreSQL's conditional Task update checks
the row revision, the expected runtime reference, and a live lease against the database
clock in the write that attaches the provider ID. The write also clears the lease. The
Docker restart proof uses real PostgreSQL Task Storage and pauses a stale dispatcher after
it reads its lease and before its conditional attachment executes. Its replacement attaches
the original Workflow ID. PostgreSQL rejects the stale write carrying a different ID.
The original Workflow and Task complete with that reference.

The managed preview exercises provider delivery and replay, and the Local World proof
exercises leased attachment against PostgreSQL.

### Automatic recovery from the PostgreSQL submission journal

The Vercel adapter opts into journaling with `submissionRecovery: true`. It stores the
prepared SDK request on the Task row under the submission lease before any provider create
or enqueue. The PostgreSQL discovery index lets a host run
`runSubmissionsOnce(taskIds)` without observing runs or repeating their invocation. The
worker recreates a missing provider run using the recorded ID, requeues a pending run, or
links an already-started run. A completed Task can still link its Workflow without dispatching
again or changing its result. An already-failed Workflow is linked and marks an active Task
failed without waiting for observation. The conditional attachment clears the journal and
lease. Submission attempts use the shared runtime span with a link to admission when available.

The Local World process probe kills the initial adapter host before provider create and again
in a separate case after queue acceptance while the first delivery is held. A replacement
worker polls PostgreSQL and resumes the original identity. Local World records one Workflow
and one create event. In the queue case the retained original delivery also reaches the
handler and the continuation audit records one execution.

### Managed recovery with PostgreSQL Task Storage

The [full adapter probe](../../packages/runtime-vercel-workflows/test/fixtures/managed-postgres-queue-ack/README.md)
ran in a protected Vercel preview against isolated Neon PostgreSQL 17. It used the real
Vercel task runtime, submission poller, Workflow executor, and PostgreSQL Task Storage.

The managed queue acknowledged the first message with a 75-second delay. The submission
function then exited with SIGKILL before returning the receipt. PostgreSQL held the original
Task, its submission journal, and its lease. The managed Workflow was still `pending`.
A separate invocation of `runSubmissionsOnce([task.id])` recovered the journal after lease expiry,
requeued the same Workflow ID, and attached it to the original Task. The compiled Workflow
step completed that Task through the adapter executor.

The managed provider exposed one new Workflow, one `run_created`, and one completed step.
PostgreSQL recorded one continuation audit row. A further flow invocation appeared in this
preview about 76 seconds after the first queue acceptance, consistent with the delayed
message. The flow log lacked a message ID. The provider history, Task linkage, and audit row
count remained unchanged after that window.

Evidence is on [deployment dpl_48b7sV765sv8wWdWnht5hHcG55DB](https://vercel.com/javierfernandes-projects/ontahi-workflow-crash-probe/48b7sV765sv8wWdWnht5hHcG55DB)
for Workflow `wrun_01M93YSV21X52QRXTS40C7M9C8` and Task `managed-postgres-queue-ack-run`.

## First slice: a durable timer

Persist a single deadline for an existing run. A timer records the run and wait identity, an
absolute due instant, and the continuation in the checkpoint. Persist the wait and its
continuation together. While waiting, the run holds no worker lease. At eligibility, a worker can
claim the wait and persist the resume decision before executing the continuation. Repeated
discovery of the same deadline must not create another resume decision. If execution then
crashes, normal checkpoint recovery applies to the continuation.

The first implementation adds a standalone timed wait to the PostgreSQL worker. Use the database clock for due
eligibility and make due work discoverable by the polling loop without an observer. The explicit Task transition
`{ kind: 'timer', dueAt, state }` exercises the contract. Revisit the authoring API once the
standalone wait and the event-or-deadline wait have both been exercised.
The Event wait can opt into continuation with `onTimeout: 'continue'`. A matching retained
occurrence timestamped strictly before the deadline wins, even when the worker polls later.
Otherwise the deadline wins and the continuation receives no Event. Both paths claim the
same persisted wait under PostgreSQL's fenced worker lease.

Retry policy decides whether another attempt is safe and what its budget is. It can use the same
durable timer to become eligible after backoff. Persist the next attempt and its eligibility
together so worker recovery cannot reset the budget or change the effect's idempotency key.
An ambiguous effect goes through reconciliation before retry eligibility is decided.
The first PostgreSQL slice applies the existing retry policy shape to provider-idempotent Task
effects with a definitive-failure classifier. It persists the policy with the next logical attempt
and tests both completion and exhaustion after replacing a worker during backoff.

A recurring schedule produces a separate invocation per occurrence. It owns occurrence identity,
overlap and catch-up policy. One-shot delayed admission also targets a new invocation, while the
timer in this slice resumes an existing run.

### PostgreSQL acceptance

- Two workers see no eligible work before the deadline.
- Stop the first worker after it persists the wait. A second worker discovers it once due,
  resumes the same run from its checkpoint, and leaves one persisted resume decision even if a
  third poll rediscovers the deadline.
- A cancelled wait does not resume. A crash after claiming the wake resumes from the committed
  continuation under the normal lease rules.
- The Event-versus-deadline race and retry-backoff cases now run on all three documented
  executors with the configurations described in the conformance matrix.
