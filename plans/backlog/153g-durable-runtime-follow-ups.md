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
- Verify recovery when the host dies between Task admission and Vercel Workflow submission.
  Verify Ontahí effect reconciliation against a managed deployment if that evidence is needed
  beyond the engine-only managed probe and the full Local World proof.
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
