# Durable Operations

A \concept{Durable Operation} is a domain operation whose work continues beyond its initial invocation.
Starting it returns the identity of a run. Progress, completion, and failure are observed through
that run.

## Declare one lifecycle

`completeAll` declares its eventual output and progress alongside the operation:

```ts
const CompleteAllProgress = value('CompleteAllProgress', {
  phase: f.enum(['updating'] as const),
});

const CompleteAllOutput = value('CompleteAllOutput', {
  completed: f.nonNegativeInteger(),
});

completeAll: operation({
  output: CompleteAllOutput,
  durable: {
    runtime: 'in-process',
    progress: CompleteAllProgress,
  },
  run: runCompleteAll,
}),
```

The input schema, contracts, requirements, progress schema, and final output remain one operation
contract. Ontahí projects the task definition that the configured runtime executes.

The operation body receives a task context when the runtime runs it. It can report progress, sleep
without hiding timing semantics, and execute declared steps. In this example `runCompleteAll`
reports the `updating` phase, completes the open Todos, and returns `CompleteAllOutput`.

> [!MARGIN] **One operation, not a command plus a job.** A queue-based application often repeats
> the same use case as an endpoint contract, job payload, status record, and polling DTO. Ontahí
> projects those runtime shapes from the durable operation's lifecycle contract instead of asking
> the application to author a second model.

## Start and follow it from Node

```ts
import { setTimeout as wait } from 'node:timers/promises';
import { TodoItem, TodoApplication } from './graph.js';

const started = await TodoItem.completeAll();
if (!started.ok) throw new Error(started.message);

const run = started.value;
let snapshot = await TodoApplication.getTaskSnapshot(run);

while (
  snapshot.status === 'queued' ||
  snapshot.status === 'running' ||
  snapshot.status === 'waiting'
) {
  await wait(500);
  snapshot = await TodoApplication.getTaskSnapshot(run);
}

console.log(snapshot.status, snapshot.result ?? snapshot.error);
```

`started.value` is a `TaskRunRef`: `taskId`, `runId`, and the status at acceptance. It is not the
final `CompleteAllOutput`.

The snapshot carries the current status, progress, eventual result, or run error. Keeping the Ref
separate lets another process, request, or screen resume observation without restarting the work.

The lifecycle crosses runtimes without changing its identity:

```mermaid
sequenceDiagram
  participant Client
  participant Server as Application server
  participant Tasks as Task runtime and store
  participant Worker as Durable worker
  participant DB as Application database

  Client->>Server: start TodoItem.completeAll
  Server->>Tasks: create run
  Tasks-->>Server: TaskRunRef
  Server-->>Client: accepted TaskRunRef
  Tasks->>Worker: execute or resume
  Worker->>DB: Queries and Commands
  Worker->>Tasks: progress and final result

  loop observe run
    Client->>Server: get snapshot(TaskRunRef)
    Server->>Tasks: read snapshot
    Tasks-->>Server: queued / running / waiting / completed
    Server-->>Client: snapshot
  end
```

Acceptance, execution, persistence, and observation may happen in different processes. The
`TaskRunRef` is what keeps them one run.

## Observe the same run from React

```tsx
const completeAll = useDurableOperation(TodoItem.domain.completeAll);

return (
  <div>
    <button disabled={completeAll.isExecuting} onClick={() => completeAll.execute()}>
      Complete all
    </button>

    {completeAll.value && <small>Run {completeAll.value.runId}</small>}
    {completeAll.isQueued && <p>Queued…</p>}
    {completeAll.isRunning && <p>{completeAll.progress?.phase ?? 'Running…'}</p>}
    {completeAll.isWaiting && <p>Waiting for a response…</p>}
    {completeAll.isCompleted && <p>Completed {completeAll.finalValue?.completed ?? 0} Todos.</p>}
    {completeAll.isFailed && <p>{completeAll.runError?.message}</p>}
  </div>
);
```

`value` is the accepted run Ref. `finalValue` is the typed eventual output. The hook keeps start
failure separate from run failure: a failed invocation creates no run; an accepted run may later
reach `failed` or `cancelled`.

Reads invalidated by the operation become stale after successful completion, not merely after the
runtime accepts the start request.

## Snapshots are the observation contract

The Runtime Protocol represents observation as a versioned `durable.operation` request. Starting
the work remains `operation.invoke`; after receiving its `TaskRunRef`, a runtime can inspect that
identity:

```ts
{
  version: 1,
  kind: 'inspect',
  run: { taskId: 'Todo.completeAll', runId: 'run-1' },
}
```

The response is a versioned `snapshot` containing queued, running, waiting, completed, failed, or
cancelled state plus progress, a pending Interaction, result, or error when present. `waiting`
means execution has checkpointed an Interaction, Event wait, or timer. Inspect
`snapshot.waitingOn` to see what the run is waiting for. An authorized response, matching
retained Event, or eligible deadline can claim the checkpoint and let the run continue.
Repeating `inspect` is the portable polling primitive.

The React boundary is one Runtime Transport observer. `useDurableOperation` consumes its
asynchronous snapshot sequence; the transport chooses how to produce it from its capabilities. The
Fetch transport polls with repeated `inspect` requests and stops at `completed`, `failed`, or
`cancelled`. The WebSocket transport subscribes once and receives the same snapshots by push,
without changing component code, lifecycle state, or completion-time cache invalidation.

Polling cadence belongs to Fetch configuration, not the hook:

```ts
const client = createFetchGraphClient({
  runtimeTransport: {
    endpoint: '/runtime/ontahi/runtime',
    durableOperation: { pollIntervalMs: 750 },
  },
});
```

Or select pushed observation explicitly:

```ts
const runtimeTransport = createWebSocketRuntimeTransport({ url: '/runtime' });
const client = createRuntimeGraphClient({ runtimeTransport });
```

The WebSocket observer releases the session subscription when the hook aborts or a terminal
snapshot arrives. It ignores duplicate, out-of-order, mismatched-run, and post-terminal delivery.
A disconnect ends active observation without replay or automatic resubscription; WebSocket alone
does not imply durability or exactly-once delivery. A host whose Task Runtime only supports
inspection may poll on the server and push changed snapshots, while the browser still performs no
polling.

The conventional same-origin client uses `POST /runtime` for invocation, Graph Read, Graph Command,
and inspection. `OntahiGraphProvider` exposes the same Runtime Transport capability consumed by the
Durable hook. Express requires an explicitly configured common dispatcher and trusted
request-context factory before mounting that path; it does not expose Task state automatically.
The legacy Task snapshot GET remains only as a bounded compatibility surface during endpoint
migration.

### Report resource usage with progress

A durable operation can include a resource summary in `snapshot.progress.resourceEvidence`.
Include the field in the operation's progress schema and publish it with the task context. For
model usage, `projectResourceEvidence(usage, 'summary')` from
`@ontahi/core/runtime/server` projects the reported calls into the shared evidence format:

```ts
const evidence = projectResourceEvidence(reportedUsage, 'summary');
yield *
  context.progress({
    phase: 'generating',
    ...(evidence?.visibility === 'summary' ? { resourceEvidence: evidence } : {}),
  });
```

Report the cumulative usage for the same run with each update. Progress is a snapshot, so Devtools
Activity displays the latest summary with input and output token counts when available. Deduplicate
provider reports before projecting them and carry the accumulated usage across interaction
checkpoints. While a run is waiting, a provider may still owe usage for the call that opened the
interaction. Include that call once its usage arrives. Durable progress accepts summary evidence;
keep per-attempt debug details at the execution boundary.

## Persist Assistant history

Use `assistant.entities.Conversation` and `assistant.entities.Message` from
`@ontahi/core/runtime/server` to store a transcript through your app's Data Graph.
The Entities have graph names `AssistantConversation` and `AssistantMessage`.
Map them alongside the app's Entities and map the ordered `Conversation.messages`
relation to the Message's `conversation` reference, using `position` for ordering.
For SQLite, enforce unique positions per conversation in the table schema.

```ts
const { Conversation } = assistant.entities;
const history = query(Conversation)
  .where(row => row.id.eq(conversationId))
  .include(row => ({
    messages: row.messages
      .orderBy(message => message.position)
      .select(message => ({ role: message.role, text: message.text })),
  }));
```

The host writes visible messages with stable IDs, a position, and a `user` or
`assistant` role. It can link messages to the durable turn with `runId` and track
a pending turn with `activeRunId`. Task Storage still owns execution checkpoints
and pending Interactions. The host controls graph exposure and authorization.

When an adapter observes visible messages, it can pass them to
`assistant.writeHistory(transaction, { conversationId, activeRunId, messages })`.
Supply globally stable message IDs and pass newly observed messages in transcript order.
Repeated IDs update their existing row and keep their original position. New IDs are
appended in the order supplied. Include `runId` when the adapter can correlate a message
with a durable turn. Only pass observed visible messages, including confirmed replies.
Use the same Data Graph transaction for any application metadata that must commit with
the transcript.

For an engine that reports snapshots, configure `assistant.observeHistory(engine, options)`
with the conversation ID and your Data Graph transaction function. Use the returned observer
for the canonical snapshot of an active or recovered turn. It correlates messages with the
run and persists them before returning the snapshot. An optional metadata writer can use the
same transaction for adapter-specific fields. A failed engine read leaves history intact.

For snapshot-based engines, `assistant.engineTurn(options)` produces a conversation
binding for `assistant.turn({ conversation })`. It sends the initial prompt, observes
streamed text, and delivers a reply to the pending engine question on the original turn.
The host provides the current session, the active turn checkpoint, and its snapshot
handler. Return `settled: true` in the current turn snapshot once the engine is idle
and the host considers the turn complete, or release the active checkpoint as part of
that snapshot inspection. That handler can use the history observer and attach workspace-specific results.

Use [`@ontahi/opencode`](../../../packages/opencode/README.md) to create an engine
for an existing local OpenCode server. The host selects the workspace, agent, and
model. The package translates OpenCode snapshots, native questions, and text events.

## Run an Assistant turn with an open question

Use `assistant.turn` from `@ontahi/core/runtime/server` inside an explicit durable
execution. For an engine with a native open-text question, pass a conversation service:

```ts
import { assistant } from '@ontahi/core/runtime/server';

const execution = assistant.turn({
  conversation,
  input: assistant.nativeInput({ validateReply: text => text.length <= 500 }),
});
```

Wollok.ia's conversation service coordinates the engine session, transcript, workspace
snapshots, diffs and tests. Ontahí supplies the run reference and progress callback,
serializes message progress and summarizes usage, and maps the native question to a
durable Interaction. The conversation-service form uses native input by default.

### Project an open question as a tool

For an engine binding built from `start` and `resume`, Ontahí supplies an open-text
`questionTool` by default. Its name is `ask_question` and its argument is a string
`question`. Project this descriptor as an MCP tool or as a model function in a
LangGraph loop. Return the tool call as an input request so Ontahí can checkpoint
the wait. If an adapter registers tools when it opens the session, it can use
`assistant.question().tool` to obtain the same descriptor.

Use `input: false` to omit the tool and reject input requests. Use
`input: assistant.nativeInput()` when the engine already exposes a question.
Use `assistant.input` to override the name, wording or argument schema:

```ts
import { graphSchema } from '@ontahi/core';
import { assistant } from '@ontahi/core/runtime/server';

const question = assistant.input({
  name: 'ask_name',
  description: 'Ask the participant for a name.',
  arguments: graphSchema.object({ question: graphSchema.nonEmptyString() }),
  prompt: ({ question }) => question,
});

const execution = assistant.turn({
  input: question,
  start: ({ input, context, questionTool }) => engine.start(input, questionTool, context),
  resume: ({ reply, context }) => engine.resume(reply, context),
});
```

Set `durable.execution` to `execution`. The application-supplied engine functions return an
Effect with a completed result or `{ kind: 'input', request }`. Use a stable `request.id` as
the public Interaction ID, unique within the run. Set `request.replyTo` if the engine uses a separate private
request identifier. The Task checkpoint persists both before the Interaction becomes visible.
The runtime validates and claims the input reply and invokes `resume` under the same run.
An optional `validateReply` further narrows what the adapter receives.

The application still owns session recovery, workspace effects, and visible history.
Use stable engine correlation and make delivery replay-safe when a crash can occur during the
adapter call. The SQLite proof restarts while the question is waiting and verifies one engine
start and one continuation. This API uses the existing explicit execution progress and
resource-evidence boundaries. Instrument external model calls in the engine that executes them.

## Configure the execution runtime

Choose an executor, a Task Storage implementation, and, for Event waits, a durable Event
Runtime. Data Graph storage is an independent setting. Start and observe runs through the same
Operation contract in every configuration. See the [adapter capability matrix](../03-runtimes/05-adapter-capability-matrix.md)
for the tested combinations.

For local development, start with `inProcessTasks()`. Its default Task Storage lives in memory.
Use an explicit `durable.execution` when a run must resume across a process boundary or wait for
an Interaction or Event. An explicit step returns a transition with JSON-safe state, or it
returns the final result. A worker may evaluate a step again after a crash.

### PostgreSQL worker

Apply the Task schema with `createPostgresTaskSchemaSql` and, for retained Events, apply
`createPostgresEventSchemaSql`. The application accepts the run and the worker polls the same
Task tables.

```ts
import { inProcessTasks, ontahi } from '@ontahi/core/runtime/server';
import { createPostgresEventRuntime } from '@ontahi/postgres/events';
import { createPostgresTaskStorage, createPostgresTaskWorker } from '@ontahi/postgres/tasks';

const taskStorage = createPostgresTaskStorage({ pool });
const eventRuntime = createPostgresEventRuntime({ pool });

const application = ontahi({
  storage,
  entities,
  tasks: inProcessTasks({ storage: taskStorage, deferExplicitExecution: true }),
  eventRuntime,
  events: declarations,
});

// Run this in the worker host with the projected Task definitions.
const worker = createPostgresTaskWorker({
  pool,
  tasks: taskDefinitions,
  events: { declarations },
});

await worker.run({ signal, pollIntervalMs: 1000 });
```

Use a direct or session-pooled connection. The worker renews its lease at about a third of
`leaseMs`, using the database clock. A worker that stops renewing loses its claim at expiry.
Run the polling loop in the worker host. It waits after an empty scan and surfaces failures to
the host. On shutdown, abort the signal and await the loop before closing the pool. Use
`runOnce(signal)` for custom scheduling. The [Todo export integration](../../../examples/todo-express/src/postgres-durable-export.integration.test.ts)
shows how to project a domain Operation into a worker Task definition.

### LangGraph

Use persistent Task Storage and a LangGraph checkpointer. The restart tests pair PostgreSQL
Tasks and Events with a file-backed SQLite saver. Keep the runtime instance so the worker can
poll it:

```ts
import { setTimeout as delay } from 'node:timers/promises';
import { SqliteSaver } from '@langchain/langgraph-checkpoint-sqlite';
import { ontahi } from '@ontahi/core/runtime/server';
import { createPostgresTaskEventDeadlinePoller } from '@ontahi/postgres/tasks';
import { createLangGraphTaskExecutor } from '@ontahi/runtime-langgraph';
import { Effect } from 'effect';

const runtime = createLangGraphTaskExecutor({
  checkpointer: SqliteSaver.fromConnString(sqlitePath),
  pollEventDeadline: createPostgresTaskEventDeadlinePoller({ pool }),
}).createRuntime(taskStorage, {
  createExecutionContext,
  events: { runtime: eventRuntime, declarations },
});

const application = ontahi({
  storage,
  entities,
  tasks: { runtime },
  eventRuntime,
  events: declarations,
});

// In the worker host, register the projected Task definitions before polling.
for (const task of taskDefinitions) runtime.register(task);

while (!signal.aborted) {
  await Effect.runPromise(runtime.runTimersOnce());
  await Effect.runPromise(runtime.runEventsOnce());
  if (!signal.aborted) {
    await delay(1_000, undefined, { signal }).catch(error => {
      if (!signal.aborted || error.name !== 'AbortError') throw error;
    });
  }
}
```

Run one awaited loop per worker, with `signal` supplied by its shutdown handler. Each poll claims
eligible work and can launch continuations in the background. The execution lease coordinates
competing workers. The example lets poll failures reach the host supervisor. On shutdown, wait
for the loop to exit before releasing the poller's resources. Interrupted continuations can
recover under the lease rules.

Give replacement workers access to the same persisted Task state and checkpointer, and use
`createExecutionContext` to rebuild any server resources used by steps. If you use custom
table names, pass the same Task and Event table options to the deadline poller as to their
respective runtime constructors. The poller is required for Event waits with
`onTimeout: 'continue'`. The loop drives timers, retry backoff, and those Event waits without
client observation. Apply the current PostgreSQL Task schema for indexed Event wait discovery.
`runEventsOnce()` polls ordinary retained Event waits and recovers their claimed continuations
if a previous worker stopped. It requires a durable Event Runtime and Task Storage with
`listRunnableEventWaits` and conditional writes. Snapshot reads and active observation can
still drive those waits on hosts that omit the worker loop. See the [LangGraph adapter README](../../../packages/runtime-langgraph/README.md).

### Vercel Workflow

Generate the workflow and step modules from the analyzed application with
`renderVercelWorkflowModules`. Connect the generated `getTaskWorkflow` resolver to
`createVercelWorkflowTaskRuntime` and pass `tasks: { runtime }` to `ontahi`. In the host worker
module, export the executor functions imported by the generated entrypoints. Both use the
same persistent Task Storage.

```ts
import { createVercelWorkflowTaskRuntime } from '@ontahi/runtime-vercel-workflows/runtime';
import { createVercelWorkflowTaskExecutor } from '@ontahi/runtime-vercel-workflows/executor';

const runtime = createVercelWorkflowTaskRuntime({
  taskRunStore: taskStorage,
  resolveWorkflow: getTaskWorkflow,
});
const application = ontahi({
  storage,
  entities,
  tasks: { runtime },
  eventRuntime,
  events: declarations,
});

// In the host module imported by the generated worker entrypoints.
const executor = createVercelWorkflowTaskExecutor({
  taskRunStore: taskStorage,
  getTaskDefinition,
  createExecutionContext,
  events: { runtime: eventRuntime, declarations },
});
export const runTaskInVercelWorkflow = executor.runTask;
export const runTaskStepInVercelWorkflow = executor.runTaskStep;
```

Supply the application Task definitions through `getTaskDefinition` and rehydrate graph resources
with `createExecutionContext`. Tag the Operations selected by the generator with `durable.runtime: 'vercel-workflow'` and
deploy the generated modules through the host's Vercel Workflow build integration.
For automatic submission recovery with PostgreSQL Task Storage, apply the current Task schema
and set `submissionRecovery: true`. A worker calls `runSubmissionsOnce(taskIds)` in its polling
loop. It recovers the same Task and Workflow identities from the submission recorded before
provider calls. See the [Vercel Workflow adapter README](../../../packages/runtime-vercel-workflows/README.md).

### Cancel from a trusted server

For the deferred PostgreSQL setup, use `worker.cancel(ref)`. With Vercel Workflow or LangGraph
and conditional Task Storage, use the configured Task runtime's `cancel(ref)`. Use
`cancelEventWait(ref)` for a pending Event subscription in those adapters. Authorize the caller
in your host before exposing either action. Cancellation fences later Task writes. An external
request already sent can still commit and may need reconciliation.

## Resume after a timer

In an explicit `durable.execution` step, return a timer transition with an absolute ISO deadline
and the JSON-safe state for the next step. The recipes use `Effect` from `effect` inside the
execution's `steps` map. This step sets the deadline 30 seconds from the host clock:

```ts
run: ({ state }) =>
  Effect.succeed({
    kind: 'timer',
    dueAt: new Date(Date.now() + 30_000).toISOString(),
    state: { ...state, step: 'refresh' },
  }),
```

Register `refresh` in the same execution. The checkpoint keeps both the deadline and the
continuation. The PostgreSQL worker discovers due timers in its polling loop, Vercel Workflow
uses its native sleep, and LangGraph uses the worker loop above. A due time is the earliest
eligible time. Dispatch can happen later. Recurring schedules would start a new run per
occurrence.

## Resume on an Event or a deadline

Use a retained Event Runtime. Here `customerReady` is a registered Event declaration and
`customerRef` is in the Task input. The continuation receives the matched occurrence in
`event`, or `undefined` when the deadline wins:

```ts
waitForCustomer: {
  run: ({ input, state }) =>
    Effect.succeed({
      kind: 'event',
      state: { ...state, step: 'finish' },
      event: {
        id: 'customer-ready',
        declaration: customerReady,
        correlation: { customerRef: input.customerRef },
        timeoutMs: 60_000,
        onTimeout: 'continue',
      },
    }),
},
finish: {
  run: ({ event }) =>
    Effect.succeed({
      kind: 'complete',
      result: event ? { outcome: 'ready' } : { outcome: 'timed-out' },
    }),
},
```

A matching retained Event visible to the delivery poll wins if its timestamp is strictly before
the deadline. The deadline wins ties. Both paths compete for the same checkpoint, so a duplicate
or later Event cannot resume it again. LangGraph needs the deadline poller shown above.

## Admit a run and protect its external effects

A durable Operation can set `idempotency.policy` to `reuse-running` or `skip-if-completed`
with a compatible executor and atomic Task Storage. Both policies reuse a queued, running,
or waiting run. After completion, only `skip-if-completed` reuses that run. An ordinary
failed or cancelled run releases the key. A run with an ambiguous external effect retains the
key and returns `reconciliation-required` on another matching invocation.

Use `idempotency.key(input)` for a business-defined equivalence key. It takes precedence over a
trusted webhook delivery identity. Keys are scoped by Operation and invocation authority. Run
references distinguish `created`, `reused`, `already-completed`, and
`reconciliation-required` for these policies. Apply the updated Task schema when using PostgreSQL.

For a provider that accepts idempotency keys, declare the effect with
`defineIdempotentTaskEffect({ id, retryWindowMs, execute })`. In explicit Task execution, call
`prepare(context, occurrence, input)` and return a `continue` transition with the prepared
value in its state. The next step calls `run(prepared)`. The persisted checkpoint carries the
provider key and input across worker recreation. Give separate logical calls separate occurrence
identities. Configure a conservative retry window supported by the provider.

A worker can send the same effect request more than once. The provider must enforce its contract
for the same key and input. If the window expires, the Task retains the checkpoint and records
an ambiguous outcome for reconciliation. The effect declaration covers that capability's calls.
List the helper's `metadata` in `durable.externalEffects` to expose that declared contract in
reflection. Coverage of other effects in arbitrary TypeScript remains unverified.

### Retry a provider-idempotent effect with backoff

Use `prepareRetry` in the first step and `runAttempt` in the next. Here `createCustomer` is a
`defineIdempotentTaskEffect` whose `execute` sends the supplied key to the provider, and whose
`isDefinitiveFailure` recognizes `provider_rejected_before_write` only when the provider
establishes that no write occurred. Use a supported idempotency window long enough for the
configured backoff.

```ts
prepareCustomer: {
  run: ({ context, input, state }) =>
    Effect.succeed({
      kind: 'continue',
      state: {
        ...state,
        step: 'attemptCustomer',
        retry: createCustomer.prepareRetry(context, 'create-customer', input, {
          maxAttempts: 3,
          when: ['provider_rejected_before_write'],
          backoff: { kind: 'exponential', initialMs: 1_000, maxMs: 8_000 },
        }),
      },
    }),
},
attemptCustomer: {
  run: ({ state }) =>
    createCustomer.runAttempt(state.retry).pipe(
      Effect.map(attempt =>
        attempt.kind === 'success'
          ? { kind: 'complete', result: attempt.result }
          : {
              kind: 'timer',
              dueAt: attempt.dueAt,
              state: { ...state, retry: attempt.retry },
            },
      ),
    ),
},
```

The initial step is `prepareCustomer`. Give each logical use its own stable occurrence
identity if the operation can create more than one customer. Keep `attemptCustomer` as the
step in the timer's state. The timer checkpoint stores the next logical attempt, the original provider key and
input, and the retry budget together. `maxAttempts` includes the first attempt. Exhaustion
fails the run. An ambiguous outcome, such as a lost response, propagates for reconciliation
without scheduling another logical attempt. A crash before recording an attempt's outcome can
replay the same logical attempt with the same provider key.

### Reconcile by external reference

For an API with a reference lookup, use `effect.reconcilable({ lookup, execute })`.
The declaration ID is optional. Give each logical use a stable occurrence unique within its Task
run. For repeated uses, derive the occurrence from a business key. Persist the prepared value in
an explicit Task checkpoint before running the effect. The helper
looks up that reference before writing and recovers any matching record. After an uncertain
write, it reconciles and issues at most one retry per execution of the helper. If that retry fails, it looks up the reference
once more. An inconclusive or unavailable lookup leaves a failed run with
`task_effect_outcome_ambiguous` and its prepared checkpoint. Starting with the same key returns
the original run with `reconciliation-required`, without launching another execution.

Have the adapter report expected HTTP and transport failures in the Effect error channel.
Return `confirmed-absent` only when the provider contract establishes that the record does
not exist and no earlier write can still commit for that reference. A search miss after a
timeout from an eventually consistent API is `unknown`. Compare the returned record and expected
input before returning `found`. Lookup and creation are separate provider actions. Hosts that
run competing workers need exclusive execution for the effect or a provider guarantee that
prevents conflicting creates for the same reference.

For an executable example with the prepare and write steps, see the
[shared reconciliation fixture](../../../packages/core/src/runtime/server/tasks/reconciliation-conformance.ts).
