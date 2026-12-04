# `@ontahi/runtime-langgraph`

Optional LangGraph.js execution adapter for explicit Ontahí durable Tasks.

Ontahí remains the owner of Operation identity, typed inputs and outputs, Task lifecycle,
Interactions, authorization, Runtime Protocol, and public snapshots. LangGraph supplies an internal
state graph, thread checkpoint, replay, and interrupt/resume mechanism. LangGraph nodes, Commands,
thread IDs, and interrupt payloads do not become public Ontahí contracts.

```ts
import { MemorySaver } from '@langchain/langgraph';
import { ontahi } from '@ontahi/core/runtime/server';
import { langGraphTasks } from '@ontahi/runtime-langgraph';

const application = ontahi({
  storage,
  tasks: langGraphTasks({ checkpointer: new MemorySaver() }),
  entities,
});
```

The adapter executes Tasks with an explicit `execution` definition through LangGraph. Legacy Task
functions are delegated to Ontahí's in-process executor, allowing an application to compare
runtimes without rewriting unrelated Operations.

## Persistence

Inject any LangGraph `BaseCheckpointSaver`. `MemorySaver` is useful for local interaction testing.
For restart testing, install `@langchain/langgraph-checkpoint-sqlite` and inject a `SqliteSaver`; a
production host can provide another durable checkpointer.

Task storage and the LangGraph checkpointer have different responsibilities:

- `TaskStorage` is the source for public lifecycle, progress, Interaction, result, and Activity;
- the LangGraph checkpointer owns provider replay state under an internal thread ID derived from
  the Ontahí Task Run identity;
- the private Task execution checkpoint retains claimed interaction responses needed to reconstruct
  that provider thread when its checkpoint is missing or stale;
- a response is authorized and atomically claimed through `TaskStorage` before LangGraph receives a
  resume Command.

An unanswered Interaction publishes `status: 'waiting'`. Its successful atomic claim returns the
run to `running` before LangGraph resumes the checkpoint, so provider interrupt state does not leak
into Ontahí's public lifecycle.

On recovery, the adapter compares the provider state with the authoritative Ontahí execution
checkpoint. A missing or stale LangGraph thread is discarded and rebuilt from `TaskStorage`; a
claimed response first replays earlier interactions, verifies the pending interrupt identity, and
then resumes it.

Explicit steps may be replayed after failure, so application effects still require appropriate
idempotency. The adapter is an execution comparison and does not add an LLM, agent loop, LangSmith,
or model memory.

## Durable configuration

`langGraphTasks({ storage, checkpointer, events: { runtime, declarations } })` composes the
executor with Task Storage and a durable Event Runtime. PostgreSQL Tasks and Events plus a
SQLite checkpointer are exercised by the process-restart integration test. An independent host
reopens the provider checkpoint and the same Task run after the first worker stops.

Task Storage with atomic admission supports `reuse-running` and `skip-if-completed`. Ambiguous
external effects retain their checkpoint and admission key for reconciliation. Conditional Task
writes enable a renewable execution lease, fenced cancellation, and retained Event waits. Use
`executionLeaseMs` to change the default 60-second lease. A worker that loses ownership cannot
publish later Task progress or results.

An Event wait persists in Task Storage. The worker can poll ordinary Event waits independently
of client observation. Snapshot reads and active observation can also drive polling. Task Storage atomically claims the matched occurrence before the executor acknowledges
delivery and resumes the checkpoint. A host can use `cancelEventWait(ref)` to remove a pending
wait. Its retained occurrence stays available to other subscribers.

For wiring and capability details, see the
[Durable Operations guide](../../docs/developers/02-core-concepts/09-durable-operations.md) and
[conformance matrix](../../docs/durable-operation-conformance.md).

### Drive durable waits in a worker

Use PostgreSQL Task Storage and apply the current Task schema. Create a LangGraph runtime with a
persistent checkpointer, register the explicit Tasks, and call `runtime.runTimersOnce()`
periodically from the worker host. A Task step parks a timer by returning
`{ kind: 'timer', dueAt, state }` with a UTC ISO deadline and the continuation state.
Each poll discovers due waits and unfinished timer continuations for those Tasks.
The LangGraph execution lease coordinates the continuation across workers.

Call `Effect.runPromise(runtime.runEventsOnce())` in the same loop to handle retained Events for
ordinary waits. Apply the current PostgreSQL Task schema for the discovery index. Both
operations use the registered Task definitions. Two workers can poll independently, and the
Task Storage claim consumes the wait only once. If a worker stops after claiming the Event,
another poll can discover the persisted continuation.

For Event deadlines, pass `createPostgresTaskEventDeadlinePoller({ pool, tables, events })`
as the executor's `pollEventDeadline` option. Use the same Task and Event tables as the
configured storage and Event runtime. A retained Event wait can opt into `onTimeout: 'continue'` with a `timeoutMs`. The same
worker poll discovers these waits before their deadlines. A matching retained Event visible
to the poll wins if its timestamp precedes the deadline, even if the worker polls late.
The deadline wins ties and resumes the saved state without an Event. PostgreSQL supplies
the deadline clock, and a LangGraph lease coordinates polling across workers.

Provider-idempotent effects can return a retry outcome from `runAttempt`. Park that outcome
as a timer and put its updated retry state in the continuation. The checkpoint keeps
the original provider key and attempt budget across worker restarts.
