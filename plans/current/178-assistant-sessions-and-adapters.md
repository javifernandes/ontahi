# 178. Assistant Sessions and Adapters

Status: current

Canonical ID: `ontahi://plans/178-assistant-sessions-and-adapters`

Shapes: [Model-Backed Operation Execution](../../atlas/items/model/model-backed-operation-execution.md),
[Operation Implementation Binding](../../atlas/items/model/operation-implementation-binding.md),
[Durable Operation](../../atlas/items/model/durable-operation.md), and
[Operation Interaction](../../atlas/items/model/operation-interaction.md).

Related plans:

1. [125. Ontahi AI Operations](../research/125-ontahi-ai-operations.md)
2. [154. Semantic Program Kernel and Distributed Evaluation](../research/154-semantic-program-kernel-and-distributed-evaluation.md#participants-sessions-and-program-runs)
3. [153c. Operation Interactions and Resumption](../done/153c-operation-interactions-and-resumption.md)
4. [153d. LangGraph Task Runtime Comparison](../done/153d-langgraph-task-runtime-comparison.md)
5. [163. Operation Implementation Bindings and Variants](../current/163-operation-implementation-bindings-and-variants.md)
6. [170. Model Tool Projection and Agentic Operation Execution](../next/170-model-tool-projection-and-agentic-operation-execution.md)
7. [177. SQLite Data Graph and Local Runtime](../current/177-sqlite-data-graph-and-local-runtime.md)
8. [182. Provider-Neutral Agent Runs And Monitoring](../research/182-provider-neutral-agent-runs-and-monitoring.md)

## Summary

Let an Ontahi application compose an Assistant with a local agent engine or a host-owned model
loop. Reuse durable Operations for turns, typed Interactions for participant replies, and existing
observation and evidence paths. Assistant supplies built-in `Conversation` and `Message` Entities
on the application's Data Graph. The application owns presentation, instructions, and its domain
artifacts. In Wollok.ia, the selected engine reads and edits the exercise repository using its
workspace tools. Application tool grants are optional. Wollok.ia is the first consumer and should be able to
offer different engine and model configurations, including a student's own connection.

The first runtime slice is underway. The fuller engine and conversation model remains subject
to the verification gates below.

## Research and evidence

Wollok.ia already uses a local OpenCode process through an app-owned adapter. Its React chat invokes
and observes `Conversation.send` through the Ontahi Runtime Protocol. It maps engine messages,
questions, and usage into a durable turn, and computes a workspace diff and test results. See the
[Wollok.ia repository](https://github.com/uqbar-project/wollokia) and its
[durable metering integration](https://github.com/uqbar-project/wollokia/pull/3).

Two fixtures define the comparison. In the **explicit** case the user requests a question before
editing. In the **implicit** case the user asks to create an empty class in `solucion.wlk` and
omits its name. The configured Assistant should infer that a question is needed. For each case,
check the repo before the reply, resume the same turn, and verify streamed text and the Git diff
afterward. A separate run terminates the process while the question is pending.

| Engine and model                                | Explicit question                              | Implicit question                                                                              | Same running turn, stream, and diff                                                                                | Process restart while waiting                                                                                                                                            |
| ----------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OpenCode, baseline in Wollok.ia                 | Verified with an open question and API reply   | Observed clarifying questions in Wollok.ia. Canonical class fixture not independently recorded | Verified in Wollok.ia                                                                                              | Wollok.ia restart recovered the pending question with OpenCode still running. OpenCode process death was not verified                                                    |
| Codex App Server, ChatGPT login                 | Verified with a dynamic tool                   | Not run                                                                                        | Verified over JSON-RPC, including token and diff events                                                            | Reloaded the same thread. The turn was interrupted and the pending question was not replayed                                                                             |
| LangGraph with DeepSeek Flash and SQLite        | Verified. The graph required the question tool | Model choice to ask was not tested                                                             | Verified via a graph checkpoint, a constrained edit tool, streamed text, and Git diff                              | A separate process resumed the same checkpoint. A later sequential attempt detected completion without another edit or inference                                         |
| Gemini CLI 0.72.1 over ACP                      | Mock model only                                | Mock model only                                                                                | Actual CLI and ACP transport verified with a custom MCP question. The client handled the file write                | `session/load` replayed history and the tool call. The pending question was not reissued. Live inference was blocked by authentication                                   |
| Antigravity CLI 1.5.26 over ACP, Google login   | Verified with a custom MCP question            | Verified with a custom MCP question                                                            | Both verified. Built-in question validation rejected zero choices in a separate trial, and the agent asked in chat | `session/load` replayed the session and tool call. The question was not reissued and the file stayed intact                                                              |
| Pi 1.8.0 with DeepSeek Flash                    | Verified via an extension using `ctx.ui.input` | Verified via the same extension                                                                | Both verified through RPC with a constrained edit tool                                                             | Reloaded the same session file and history. The input request was not replayed and there was no active turn                                                              |
| Claude Agent SDK 0.3.337 with Claude Sonnet 4.6 | Verified with an SDK MCP tool                  | Verified with an SDK MCP tool                                                                  | Both verified via the same SDK query, with incremental text and Git diff                                           | Recovered the session and tool-call history after the transcript flushed. A new user message succeeded. The pending question was not reopened and the file stayed intact |

These are integration spikes in disposable repositories. In particular, the LangGraph replay
check was sequential. At-most-once response admission under concurrency belongs to the durable
Operation verification. The LangGraph experiment used a model loop inside a graph. The existing
[LangGraph Task adapter](../../packages/runtime-langgraph/README.md) serves a separate purpose and
can remain an independent composition choice.

### Shared Wollok.ia turn rehearsal

The local refactor extracted the typed turn cycle from `Conversation.send` at Wollok.ia commit
`4ad604d`. The comparison below used real providers and disposable repositories, through the
same Wollok.ia Runtime Protocol Operation. The shared declaration was exercised in local spikes
and is pending a repository-owned conformance fixture.

| Engine                        | Same application declaration and public Interaction                                                                                                                                                                                                               | Restart boundary exercised                                                                                                                                                                               |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Antigravity over ACP          | The MCP bridge listed Wollok.ia's `preguntar_al_alumno` name, description and input schema. The model asked for the omitted class name before editing. The Operation exposed a string input Interaction and the same run streamed the answer and showed the diff. | Reopened Wollok.ia and its Task Storage with the original ACP prompt and MCP request alive. The adapter delivered one answer.                                                                            |
| LangGraph with DeepSeek Flash | The host projected the same declaration as a model function and used the same argument validation. The graph required the question tool in this fixture. The Operation exposed the same string input Interaction, incremental text and diff.                      | Stopped both Wollok.ia and the engine while waiting. A fresh process reopened the graph checkpoint and resumed the original run. A later process rejected repeat delivery and made no inference or edit. |

The [packed SQLite proof](https://github.com/javifernandes/ontahi/pull/408) shows that a clean
consumer can recover ordered Messages and a waiting Task from the same database in fresh
processes. The engine rehearsals are separate from that storage proof. They retained Wollok.ia's
local state and verified recovery at the adapter boundary. The completed-run replay check is
sequential and does not establish concurrent delivery or exactly-once workspace effects.

## Scope

- An app-bound Assistant definition with an identity, instructions, an engine binding, and an
  explicitly scoped workspace and optional application tool grants.
- Built-in `Conversation` and `Message` Entities with ordinary Data Graph persistence, ordered
  history and application authorization. An app can extend the model with related domain data.
- One engine binding per session. Configuration can expose engine and model selection and respect
  provider authentication options. Start a separate session to switch engines in the first slice.
- One durable turn at a time for the first consumer. Opening and reading the conversation,
  observing text, answering a typed question, cancelling, recovering, and showing interruption
  use existing Ontahi surfaces where possible.
- Optional read-side capabilities for session context occupancy and provider limits or balance.
  Per-attempt token usage remains operational evidence attached to a turn.
- A local vertical proof before promoting the draft API. Migrating persistent local Wollok.ia
  conversations depends on the SQLite Data Graph deliverables in plan 177.

## Non-goals

- Engine switching inside an active conversation, automatic fallback, and replay of potentially
  applied workspace effects on another engine.
- A universal transcript format for private engine history, cross-engine checkpoint migration,
  shared long-term memory, and background autonomy.
- A new chat transport for the browser or a common UI. Wollok.ia owns diff, tests, code and
  Markdown rendering, and how the conversation is presented.
- Centralized provisioning, credentials shared between students, and promises about the
  availability or size of third-party free tiers.
- General filesystem or terminal authority for model-backed graph Operations.
- Background delegated-agent control planes and monitoring boards. Plan 182 owns the reusable
  Agent Run observation boundary; this plan remains participant-facing Conversation and turn work.
- A separate Assistant storage adapter. Storage selection follows the app's Data Graph setup.
- Unification of Task Storage or resource evidence with Entity storage, and generic routing
  of Entities across storage providers. Track those as separate follow-ups.

## Proposed boundaries

Plan 154 already separates Assistant configuration, Session state, and evaluation state. For this
slice an Assistant is a configured receiver in trusted composition. Assistant registers its
Conversation and Message Entities with the application's Data Graph. A Conversation binds
participants and ordered visible Messages to one engine binding and an opaque engine session
reference. An Ontahi run identifies one public turn. Engine prompt, request, and tool-call IDs
remain private to the adapter and may correlate to that run.

| Owner               | Owns                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Wollok.ia           | Student instructions, user-facing conversation, selected exercise, workspace snapshots, Git diff and test results               |
| Ontahi              | Canonical invocation, run identity, progress, typed Interaction, authority, reply claim, terminal state, and `resourceEvidence` |
| Assistant adapter   | Engine lifecycle and correlation, session association, declared recovery capabilities, tool transport, and event translation    |
| Engine or host loop | Model-facing history, provider calls, engine-private tool state, and any private checkpoint                                     |

```mermaid
flowchart LR
  Browser["Wollok.ia browser"]
  App["Assistant Conversation and Message Entities"]
  Run["Ontahi durable run and Interaction"]
  Bind["Assistant definition and adapter"]
  Engine["Local agent or host-owned model loop"]
  Work["Exercise workspace, diff and tests"]
  Browser <-->|"Runtime Protocol"| App
  App <-->|"Conversation.send"| Run
  Run <-->|"text, interaction and result"| Bind
  Bind <-->|"ACP, SDK or private RPC"| Engine
  Engine <-->|"workspace tools within the engine boundary"| Work
  App -->|"app snapshots for diffs and tests"| Work
  Bind -.->|"optional application capability calls"| App
```

Persist the session binding and recovery locator before starting a turn that may outlive the
connection. Persist public Interaction identity and correlation before publishing a wait. Keep
visible history in Conversation and Message and operational progress in the run. Retain engine
history separately. Deduplicate progress and usage by stable run, message or attempt identity where
provided. History replay restores a read model and can be visible without admitting a new turn.

### Turn and reattachment

```mermaid
sequenceDiagram
  participant UI as Wollok.ia
  participant O as Ontahi Task Runtime
  participant A as Assistant adapter
  participant E as Engine or host loop

  UI->>O: Invoke Conversation.send(session, text)
  O->>A: Start with run identity and session binding
  A->>E: Start one engine prompt
  E-->>A: Text delta
  A-->>O: Correlated progress and usage evidence
  O-->>UI: Observe progress
  E->>A: Request an open question
  A->>O: Supply input request and private reply locator
  O->>O: Apply app declaration and persist Interaction checkpoint
  O-->>UI: Publish waiting interaction
  opt Browser reconnects
    UI->>O: Observe the existing run
    O-->>UI: Return the waiting snapshot
  end
  UI->>O: Respond with run and interaction IDs
  O->>O: Reauthorize, validate and atomically claim reply
  O->>A: Deliver claimed response
  A->>E: Resolve the original tool call or checkpoint
  E-->>A: More text and terminal outcome
  A-->>O: Complete existing run
  O-->>UI: Result and application artifact references
```

### Recovery after a process stops

```mermaid
flowchart TD
  Start["Load public run and adapter recovery locator"]
  Alive{"Can the adapter attach to the original live turn?"}
  Checkpoint{"Can the adapter reopen the same pending interaction from durable state?"}
  Attach["Attach to the original prompt and recover its reply state"]
  Restore["Restore checkpoint and correlate the pending interaction"]
  Finish["Close the public wait as interrupted and retain recoverable history"]
  Reply{"Is reply delivery acknowledged?"}
  Observe["Observe the same turn without resending"]
  Wait["Keep waiting or reconcile an unacknowledged claim"]
  Inspect["Inspect workspace and retained evidence before offering a new turn"]
  Start --> Alive
  Alive -->|Yes| Attach --> Reply
  Alive -->|No| Checkpoint
  Checkpoint -->|Yes| Restore --> Reply
  Checkpoint -->|No or correlation fails| Finish --> Inspect
```

Advertise separate capabilities for live reattachment and restoring a pending turn. Engine
history import can be optional and independent of either capability. Determine the actual result
per run. A capability says what an adapter can attempt, while
engine reachability, retained state, correlation and authority decide whether that run can resume.
A public reply claim survives restart. Delivery to a private engine can still be uncertain. If the
engine does not acknowledge a delivery or support reconciliation, interrupt with explicit side-effect
uncertainty and surface the workspace diff when available. Treat host-controlled and engine-owned
effects according to their actual evidence and replay guarantees.

## ACP adoption

| ACP feature                                                           | Proposed use                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `initialize` and capability negotiation                               | Implement in the ACP adapter. Translate checks into the small set of capabilities the Ontahi host needs.                                                                                                                                                                                                                 |
| `session/new`, `session/load`, `session/prompt`, and `session/update` | Adopt at the engine boundary. Keep ACP IDs and message variants in the adapter. Distinguish replayed history from live progress and test open-turn recovery independently of `loadSession`.                                                                                                                              |
| `elicitation/create` form mode                                        | Map a supported text field to a typed input Interaction, with accept, decline and cancel semantics. Advertise support only for modes the host can actually service. Use a narrow MCP tool where the engine's native question cannot deliver open text.                                                                   |
| `session/request_permission`, file system and terminal callbacks      | Translate permission requests into authority checks or an existing approval Interaction. Serve filesystem calls only through granted workspace capabilities when supported. Leave terminal callbacks out of the first proof. An engine with direct file access also needs enforcement at its process/workspace boundary. |
| Usage and context updates                                             | Translate metrics with clear scope and provenance. Keep limits and balances optional and independent of context occupancy.                                                                                                                                                                                               |

Use ACP as a protocol for compatible engines. Keep the Ontahi Runtime Protocol as the app-facing
surface for durable semantics. A first ACP adapter should target v1 and exercise its capabilities
with Antigravity before investing in more transports or versions.

See ACP [initialization](https://agentclientprotocol.com/protocol/v1/initialization),
[session setup](https://agentclientprotocol.com/protocol/v1/session-setup),
[prompt turns](https://agentclientprotocol.com/protocol/v1/prompt-turn),
[elicitation](https://agentclientprotocol.com/protocol/v1/elicitation), and
[filesystem callbacks](https://agentclientprotocol.com/protocol/v1/file-system).

### Default question support for interactive Assistants

MCP elicitation lets a server request input through a capable client. LangGraph provides
`interrupt()` and checkpointed resumption. Those primitives can underpin the same durable
Ontahí input Interaction. An engine with a native model-facing question can emit the prompt
directly. Otherwise, an adapter can project one standard open-question tool and connect it
to the engine's wait mechanism. See the [MCP elicitation SDK guide](https://ts.sdk.modelcontextprotocol.io/v2/servers/elicitation)
and [LangGraph interrupts](https://docs.langchain.com/oss/javascript/langgraph/interrupts).

The start/resume binding supplies the projected `ask_question` tool by default. MCP and
LangGraph bridges can use the descriptor supplied to their turn callbacks or obtain the same
projection with `assistant.question()` when opening a session. A host can suppress the tool
and refuse input requests with `input: false`. The native binding supplies no projected tool.
Future adapters still own registration and capability negotiation, including choosing the native
path or the fallback so there is one question capability per binding.

## Relationship with plan 170

Plan 170 addresses the inside of a model-backed Operation. It projects granted canonical Reads,
Commands, Operations and related Interaction requests into provider tools, validates each request,
dispatches it with scoped authority, and returns bounded results and nested evidence. Its first
proof remains the read-only Atlas case.

This plan addresses the outside of a turn. It binds an Assistant to a session and a durable
Operation and normalizes progress, suspension and recovery across engines. A host-owned loop can
use the plan 170 tool projection. An external engine can use optional application grants via an ACP
callback or an app-supplied MCP tool when the engine supports that boundary. The narrow class-edit
tools in the spikes were test fixtures. Wollok.ia's normal path uses the selected engine's generic
workspace tools, while Ontahi can mediate interactions and any granted application calls.
Engine-owned file operations require workspace isolation and effect evidence appropriate to that engine. Tool authorization, causation and usage
evidence should converge where the existing Ontahi contracts apply.

## Proposed Assistant API

This is the first API candidate. The signatures below are for review. Assistant is an opt-in
server module that contributes Entities and a durable turn implementation to the application.
The browser continues to use the existing Runtime Protocol.

### Declare the question in Wollok.ia

OpenCode's built-in question can use `assistant.nativeInput()` in `Conversation.send`.
The adapter forwards the engine-owned prompt as a native input request. The app can narrow
reply validation without defining a model-facing tool. Use `assistant.input` when the
adapter needs to advertise an explicitly declared tool, as in the shared MCP and LangGraph
rehearsal below.

```ts
const studentQuestion = assistant.input({
  name: 'preguntar_al_alumno',
  description: 'Pide al alumno un dato obligatorio mediante una pregunta abierta.',
  arguments: schema.object({
    pregunta: schema.nonEmptyString(),
  }),
  prompt: ({ pregunta }) => pregunta,
  reply: { type: 'string' },
});

const student = assistant.define({
  instructions: studentInstructions,
  workspace: exerciseWorkspace,
  engine: assistant.binding('wollok.engine'),
  interactions: { studentQuestion },
});

const app = ontahi({
  storage: graphStorage,
  tasks: taskRuntime,
  assistants: { student },
  assistantBindings: {
    'wollok.engine': openCodeEngine(openCodeConnection, {
      nativeQuestion: student.interactions.studentQuestion,
    }),
  },
});
```

`assistant.input` declares how a model can request an existing input Interaction. The app owns
the tool name, description, argument schema and prompt mapping. The `reply` descriptor is the
same one used by durable input Interactions. Tool arguments and the student's answer are two
separate values. The first contains the question proposed by the model, and the second is supplied
by the authorized participant.

An engine receives the JSON Schema projection of the declaration. The Assistant runtime keeps the
argument validator and prompt mapping in trusted code. For a projected call it resolves the
declaration by its configured key, validates the untrusted arguments and creates the standard
durable input Interaction. Malformed calls get a tool error and create no public wait. A native
engine can instead supply a prompt under an explicitly bound declaration after the adapter
verifies that the request is an open-text question. The runtime then uses that declaration's
reply descriptor. The ACP client name, MCP server label and server lifecycle are transport
configuration and are independent of the tool declaration.

For the other bindings, substitute `acpEngine(antigravityConnection)` or
`langGraphEngine({ graph, checkpointer })`. Both use the projection of the same
`studentQuestion`. Plan 170 extends projection to explicitly granted semantic Reads, Commands
and Operations. This first input tool grants authority only to request a reply from the
participant authorized for the current run. Workspace access comes from the engine or its host
tools and independent enforcement at that boundary.

### Keep Conversation.send as one durable turn

```ts
// Wollok.ia's durable execution for the existing Conversation.send Operation.
const execution = assistant.turn({
  assistant: student,
  conversation: ({ principal }) => conversationForExercise({ principal, exerciseId }),
  message: ({ input }) => input.text,
});
```

Wollok.ia keeps its existing Operation input, progress and output schemas. `assistant.turn`
supplies the execution steps. The browser sends `{ text }` and observes the returned `runId`.
The host resolves the exercise and conversation from trusted context. Wollok.ia captures the
before/after snapshots around that run and keeps diff and tests as app-owned artifacts.

Assistant contributes two Entities to the application's Data Graph. A `Conversation` stores the
Assistant binding, participant association, private engine session locator and active run pointer.
A `Message` stores the conversation, run, position, role and text, with a public Interaction ID
for the question and its reply. Record user messages, published questions, claimed replies and
completed assistant messages at their lifecycle boundaries with stable IDs for idempotent writes.
Live text updates are run progress. Persisting a draft assistant message during a turn is a
separate choice from recording the committed history.

| Boundary            | Durable responsibility                                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Data Graph          | Conversation and ordered visible Message history. The conversation's active run pointer is a reconnect aid.            |
| Task Storage        | Authoritative status, Interaction, claimed reply, usage evidence and the private correlation in execution checkpoints. |
| Engine or host loop | Provider transcript, original prompt or tool call, and private checkpoint where supported.                             |

Ontahí's packed SQLite proof demonstrates the two stores together in one file using separate
connections. Wollok.ia now persists its app-owned Conversations, Messages and diffs in the
SQLite Data Graph. Adopting the future built-in Entities remains a separate step. Reconcile
the conversation's active run pointer
against Task Storage on reopen, and use idempotent message identities across the two stores'
independent commits. At reply claim, retain the answer and a visible Message write intent with
its stable ID and position in Task Storage until the Data Graph commit is acknowledged. On
reopen, upsert that Message from the intent and acknowledge the projection after commit. This
can recover a missing row and safely repeat a successful write whose acknowledgement was lost.
Replay the projection without executing or resending the adapter reply.

### Contract implemented by an adapter

`JsonValue`, `TaskRunIdentity`, and `ModelResourceUsage` below designate existing Ontahí types.
Session, turn and reply locators are serializable server-only values. An engine can use structured
locators or scalar IDs. The runtime persists them without interpreting provider-specific fields.

```ts
type ProjectedInput = {
  key: string;
  name: string;
  description: string;
  inputSchema: JsonValue;
};

type AssistantTurnEvent =
  | { kind: 'text'; messageId: string; offset: number; delta: string }
  | { kind: 'text-snapshot'; messageId: string; text: string }
  | { kind: 'usage'; attemptId: string; usage: ModelResourceUsage }
  | {
      kind: 'input-request';
      key: string;
      replyTo: JsonValue;
      request: { kind: 'tool'; arguments: unknown } | { kind: 'native'; prompt: string };
    }
  | { kind: 'completed' }
  | { kind: 'failed'; message: string };

type ClaimedReply = {
  interactionId: string;
  replyTo: JsonValue;
  value: string;
};

type AssistantEngineContext = {
  instructions: string;
  workspace: { directory: string };
  interactions: readonly ProjectedInput[];
};

type AssistantEngineTurn = {
  recovery: JsonValue;
  events: AsyncIterable<AssistantTurnEvent>;
  respond(reply: ClaimedReply): Promise<'accepted' | 'uncertain'>;
  rejectInput(input: { replyTo: JsonValue; message: string }): Promise<void>;
  cancel?(): Promise<void>;
};

type AssistantEngine = {
  capabilities: {
    reattachLiveTurn: boolean;
    restorePendingInteraction: boolean;
  };
  open(context: AssistantEngineContext): Promise<JsonValue>;
  start(input: {
    context: AssistantEngineContext;
    session: JsonValue;
    run: TaskRunIdentity;
    text: string;
    signal: AbortSignal;
  }): Promise<AssistantEngineTurn>;
  recover(input: {
    context: AssistantEngineContext;
    session: JsonValue;
    run: TaskRunIdentity;
    recovery: JsonValue;
    reply?:
      | { status: 'waiting' | 'claimed'; interactionId: string; replyTo: JsonValue }
      | { status: 'accepted'; interactionId: string };
    signal: AbortSignal;
  }): Promise<
    | { kind: 'attached' | 'restored'; turn: AssistantEngineTurn }
    | { kind: 'interrupted'; reason: string; effects: 'known' | 'uncertain' }
  >;
};
```

Resolve the engine context again from trusted application configuration when starting or
recovering. The runtime calls `rejectInput` with a bounded tool error for invalid requests, so
a suspended MCP call or graph step can receive an error without a durable user wait.

Persist the session and start intent before invoking the engine. A start call may fail after an
engine accepts it. If the adapter cannot correlate that attempt to an existing prompt, surface
interruption and effect uncertainty. Persist the turn locator and the input request's
`replyTo` with the public Interaction checkpoint before exposing the wait. Ontahí assigns the
public Interaction ID, reauthorizes the answer, validates it against `reply`, and atomically
claims it. The adapter receives only the claimed answer and its private delivery locator.
`recover` locates the original turn. For a waiting or unacknowledged claim, it reconciles the
private Interaction locator. After an acknowledged reply, the original request can already be
closed. A successful reattachment continues observing the original run without calling
`respond` again. Failed reattachment marks the run interrupted and retains history and effect
evidence. Record reply acceptance durably as soon as the engine acknowledges it. A restart in
the gap between engine acknowledgement and the durable record requires reconciliation. Report
uncertainty when the adapter cannot establish what happened, without retrying the delivery
automatically.

Text offsets count UTF-16 code units from the start of a message. Preserve offsets across
reattachment using a provider cursor or recoverable adapter state. Apply a delta only at the
next expected offset. Ignore a replay of an already accepted range and reconcile any gap or
conflict from a full snapshot. An adapter unable to recover its offsets emits `text-snapshot`
instead of inventing a cursor. History alone cannot establish live progress. Deduplicate usage
by stable run and attempt identity so reattachment cannot increment totals twice.
Cancellation is advertised only where the adapter can service it. Context occupancy
and provider quota reads stay outside the required turn contract.

| Adapter                 | Opening and streaming                                                                                 | Asking and responding                                                                                                                                              | Recovery                                                                                                                                   |
| ----------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| OpenCode                | Open and observe the local session. Normalize SSE and snapshots into text and usage.                  | Bind the native open-question event to the app's input declaration. Translate a claimed reply into a reply to the original OpenCode request.                       | Reattach to the live session and verify the question is still pending. Engine process death was outside the shared-flow proof.             |
| ACP with Antigravity    | Open an ACP session with an MCP tool projection and translate `session/update` chunks.                | Publish the supplied declaration via `tools/list`. Translate the call's arguments into an input request and resolve the original MCP call with the claimed answer. | Reattach while the original prompt and MCP request survive. In the process-death spike, history reloaded but the pending request was lost. |
| LangGraph with DeepSeek | Open a thread with a SQLite checkpointer and translate the host model loop's streamed text and usage. | Project the same schema as a provider function. Persist the prompt as a graph interrupt and deliver the claimed reply with `Command({ resume })`.                  | Reopen the saved thread and find the interrupt for the original run. Completed-run retries must return without another edit or model call. |

The local Wollok.ia seam uses snapshots and streams to exercise these boundaries. The
`AsyncIterable` contract above is the proposed Ontahí surface. Generalize the event mapping after
capturing equivalent conformance tests for provider-owned requests and checkpointed interrupts.

## First runtime slice

The server runtime exposes `assistant.input` for one app-declared open-text Interaction and
`assistant.turn` as an explicit Task execution. The host supplies start and resume callbacks.
Both return an input request or a completed result. The execution validates projected tool
arguments, persists the public question ID and private reply locator, and maps the existing
Task reply to the resume callback. Progress and resource evidence still go through the
durable Operation context. The conversation-service binding also centralizes run references, progress serialization,
usage summary projection and native-question transitions. Wollok.ia supplies the service
that owns its engine session and workspace artifacts. The helper makes no external model call. Provider instrumentation
stays at the execution owner and the existing durable runtime covers the turn lifecycle.

The packed SQLite fixture uses a controlled engine. It exits the process while the question
is waiting, reopens the same run, rejects unauthorized and stale replies, and checks one
engine start and one reply delivery after retrying the response. Wollok.ia's OpenCode proof
reuses the existing app-owned Conversation and Message Entities, workspace snapshots, and diff.
The fuller engine lifecycle API and cross-store Message replay remain design follow-ups.
An engine must reconcile uncertain delivery after a crash during its resume callback.

## Built-in transcript schema

`assistant.entities` supplies Conversation with a nullable active run ID and an ordered
`messages` relation. Message carries a stable Entity ID, its Conversation reference, position,
user or assistant role, visible text, and an optional run association (stored as a nullable ID).
The host maps and authorizes both Entities through its Data Graph. The packed SQLite restart
fixture writes messages out of order, reopens the graph from another process, and confirms the
ordered transcript before and after delivering a reply to the original durable run. Engine
session state and recovery across Task Storage and Data Graph remain follow-up work.

The first history writer accepts observed visible messages from an adapter inside the host's
Data Graph transaction. It appends new IDs in order, preserves positions on replay, and records
the run association when available. Wollok.ia uses the same transaction for its engine-specific
message metadata. The writer does not submit or replay an engine reply.

## Execution slices and acceptance

1. Review the proposed Assistant definition, interaction declaration and adapter contract.
2. Use the packed SQLite composition proof from plan 177 as the baseline for built-in Entity
   persistence. Verify the Assistant schema and application authorization on that baseline.
3. Turn the local OpenCode, Antigravity and LangGraph rehearsals into a repeatable consumer
   conformance fixture. Assert that the app-owned declaration projects to both ACP/MCP and the
   in-process model function, and that both flows use the same Input Interaction contract.
4. Prove recovery and failure outcomes, including retained engine effects, and test concurrent
   reply claims and uncertain delivery separately. Reuse plan 170's projection boundary as its
   grant capabilities become available.
5. Verify shared runtime telemetry at the execution owner. Reuse the durable turn span for
   the parent and use the provider-neutral telemetry adapter for host-owned external model calls.
   When the private engine owns inference, trace the adapter invocation and keep provider-reported
   usage as resource evidence. Assert span parentage and success, failure and interruption
   outcomes, without exporting prompts, replies or credentials.
6. Migrate the local Wollok.ia history and run association to the built-in Entities, preserving
   the visible transcript and app-owned diff/tests. Update Atlas and the compatibility matrix
   once the contracts have executable evidence.

- [ ] Both canonical prompts run through the same public Operation, with text, question, reply,
      final outcome and Git diff correlated to one run.
- [ ] One app-owned input declaration projects to ACP/MCP and a provider function. Both reject
      invalid arguments and suspend the original run using the same typed Interaction.
- [ ] Browser reconnect and host restart with a still-running engine can reattach where supported.
- [ ] A full engine restart either restores the original pending interaction or surfaces interruption
      without silently resending the turn. Run one recovery proof of each outcome.
- [ ] Restart after durable reply acknowledgement while the engine is working. Reattach without
      resending, or finish as interrupted when reattachment fails.
- [ ] Crash after reply claim before its Message commit, and again after the commit before
      acknowledgement. Replay the intent to recover exactly one visible reply without delivery.
- [ ] Reattach after repeated equal text fragments. Distinguish the new fragment at a new offset
      from a replay of a previous offset, and recover gaps from a full snapshot.
- [ ] Verify external execution span parentage and terminal outcomes through shared telemetry.
- [ ] Duplicate, concurrent, unauthorized and stale replies have executable conformance cases.
      Recovery never claims an unverified workspace edit was rolled back.
- [ ] Each adapter proves its actual tool authority boundary. No app credential appears in the
      client protocol, prompt, or evidence.
- [ ] With SQLite Data Graph, reopen persistent Conversation and ordered Messages through the
      usual Entity APIs, with no Assistant-specific storage adapter. Reconcile the saved run association
      against Task Storage. Demonstrate adoption of the built-in Entities on a clean SQLite store.
- [ ] Context and provider limits can be absent. Their availability does not affect sending,
      observing or answering an Interaction.

## Decisions to resolve in review

- What is the minimum built-in Conversation and Message schema? How can apps add related
  exercise fields without copying the supplied model?
- How should the public progress schema consolidate live text deltas and replayed message
  snapshots across reconnects?
- What acknowledgement is sufficient to mark a claimed reply delivered for each adapter?
- Which parts of `assistant.turn` belong in the opt-in Assistant module versus the existing
  durable Operation authoring API?
- What is a recoverable error versus a terminal interruption, and which retained tool effects
  should be surfaced in Devtools?
- Which ACP event and effect mappings are reusable across compatible engines, and which require
  explicit per-engine capabilities or a model-facing MCP tool?

Keep this matrix as the research baseline. Add links to reproducible consumer conformance when
available, and record implemented public semantics in Atlas after the proof.
