# 178. Assistant Sessions and Adapters

Status: research

Canonical ID: `ontahi://plans/178-assistant-sessions-and-adapters`

Shapes: [Model-Backed Operation Execution](../../atlas/items/model/model-backed-operation-execution.md),
[Operation Implementation Binding](../../atlas/items/model/operation-implementation-binding.md),
[Durable Operation](../../atlas/items/model/durable-operation.md), and
[Operation Interaction](../../atlas/items/model/operation-interaction.md).

Related plans:

1. [125. Ontahi AI Operations](125-ontahi-ai-operations.md)
2. [154. Semantic Program Kernel and Distributed Evaluation](154-semantic-program-kernel-and-distributed-evaluation.md#participants-sessions-and-program-runs)
3. [153c. Operation Interactions and Resumption](../done/153c-operation-interactions-and-resumption.md)
4. [153d. LangGraph Task Runtime Comparison](../done/153d-langgraph-task-runtime-comparison.md)
5. [163. Operation Implementation Bindings and Variants](../current/163-operation-implementation-bindings-and-variants.md)
6. [170. Model Tool Projection and Agentic Operation Execution](../next/170-model-tool-projection-and-agentic-operation-execution.md)
7. [177. SQLite Data Graph and Local Runtime](../current/177-sqlite-data-graph-and-local-runtime.md)

## Summary

Let an Ontahi application compose an Assistant with a local agent engine or a host-owned model
loop. Reuse durable Operations for turns, typed Interactions for participant replies, and existing
observation and evidence paths. Assistant supplies built-in `Conversation` and `Message` Entities
on the application's Data Graph. The application owns presentation, instructions, and its domain
artifacts. In Wollok.ia, the selected engine reads and edits the exercise repository using its
workspace tools. Application tool grants are optional. Wollok.ia is the first consumer and should be able to
offer different engine and model configurations, including a student's own connection.

The proposal is open for design review. The first implementation plan should follow the scope and
verification gates below once the public API and recovery semantics are agreed.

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
  A->>O: Supply interaction and recovery correlation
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
  Attach["Attach to the original prompt and verify interaction correlation"]
  Restore["Restore checkpoint and correlate the pending interaction"]
  Finish["Close the public wait as interrupted and retain recoverable history"]
  Reply["Apply a claimed reply once or keep waiting"]
  Inspect["Inspect workspace and retained evidence before offering a new turn"]
  Start --> Alive
  Alive -->|Yes| Attach --> Reply
  Alive -->|No| Checkpoint
  Checkpoint -->|Yes| Restore --> Reply
  Checkpoint -->|No or correlation fails| Finish --> Inspect
```

Advertise separate capabilities for live reattachment, history recovery, and restoring a pending
turn. Determine the actual result per run. A capability says what an adapter can attempt, while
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

## Draft API for discussion

The proposed example keeps Wollok.ia's existing client contract. The authoring names below
are placeholders for review. The Assistant module owns its data model and uses the same storage
configuration mechanism as other Entities.

### Declare the Assistant in server composition

```ts
const app = ontahi({
  storage: graphStorage,
  tasks: taskRuntime,
  assistants: {
    student: assistant({
      instructions: studentInstructions,
      engine: assistantBinding('wollok.engine'),
      workspace: exerciseWorkspace,
    }),
  },
  assistantBindings: {
    'wollok.engine': openCodeEngine(openCodeConnection),
  },
});
```

`exerciseWorkspace` is resolved by the host from the authorized exercise. OpenCode receives the
scoped directory and uses its own reading and editing tools. Wollok.ia provides the instructions,
presentation, diff and tests. The Assistant's input Interaction lets the engine ask the student
for missing information. The example needs no application tool grants. A different app can add
explicit grants such as an Atlas graph search. A host-owned loop can supply reusable, scoped
workspace tools and use plan 170 for granted semantic Operations.

The binding must run the engine with the access policy it claims to support. A workspace path by
itself gives context. Enforcement comes from the engine or its process boundary. The app may use
guarded host callbacks with engines that support that alternative.

### Persist Conversation and Message in the Data Graph

Register the built-in Entities through the Assistant module. A Conversation belongs to an
Assistant and represents its participants, engine binding, opaque session reference and run
association. Messages belong to a Conversation, carry the public role and content, and retain
their order and turn correlation. Wollok.ia can relate its exercise and artifacts to the
Conversation or run. App-level authorization applies to both reading messages and answering
Interactions. An engine session reference stays server-side.

| Store                  | Durable responsibility                                                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Application Data Graph | Assistant's built-in Conversation and Message Entities and app-owned Entities or relations for exercise artifacts. An active run pointer in the Conversation supports reconnecting the UI. |
| Existing Task Storage  | Authoritative run state, progress, pending Interaction, claimed reply and terminal outcome. Private adapter correlation may live in the execution checkpoint.                              |
| Engine or host loop    | Private provider transcript, currently active question and any engine checkpoint. The adapter decides whether the stored reference can reopen that request.                                |

Wollok.ia currently keeps its session association and artifacts in `conversation.json`, uses
`tasks.sqlite` for durable runs, and reads the OpenCode transcript for visible chat history. The
local migration needs the SQLite Data Graph adapter from plan 177. Keep Task Storage and evidence
on their existing interfaces during this change. The app can use one SQLite database for Entity
and Task adapters once supported. Verify the consistency contract across those adapters explicitly
and reconcile the Conversation's run pointer against Task Storage on startup.

### Keep Conversation.send as the durable Operation

The minimal first consumer keeps the current input, progress and final output. `assistantTurn`
would build the explicit start and respond steps that Wollok.ia currently supplies through
`turnExecution(conversation)`.

```ts
// Illustrative override of the built-in Conversation.send operation for Wollok.ia.
send: operation({
  input: schema.object({ text: schema.nonEmptyString() }),
  durable: {
    runtime: 'in-process',
    progress: conversationProgress, // Current phase, message and resourceEvidence.
    finalOutput: schema.boolean(),
    execution: assistantTurn({
      assistant: student,
      conversation: ({ principal }) => conversationForExercise({ principal, exerciseId }),
      message: ({ input }) => input.text,
      artifacts: workspace.captureTurnDiff,
    }),
  },
  run: () => Effect.dieMessage('Conversation.send requires durable execution'),
}),
```

1. The browser sends only `{ text: 'Creá una clase nueva vacía en solucion.wlk.' }` and receives
   the usual durable run reference. The server obtains the Principal and the exercise from its
   trusted context, resolves or creates the built-in Conversation in the Data Graph, and starts
   one engine prompt.
2. The adapter maps the missing-name question to a typed input Interaction on that run.
   `Conversation.answer` can remain the app’s convenience operation. It resolves the run and
   delegates to the existing authenticated Interaction response path. Task Storage validates and
   atomically claims the reply before the adapter delivers it to the corresponding tool call.
3. The app correlates its before/after workspace snapshots to the run, persists the Git diff and
   exposes the final state through the existing inspection operation. Assistant records the
   visible messages. The UI continues to use its own chat and diff components.
4. On reopen, `Conversation.inspect` resolves the saved conversation and the run pointer. A
   recoverable run reattaches to the original wait. If the engine has lost it, the public run
   reports interruption and the app can still show the recorded question and any workspace diff.

The `artifacts` field is an open authoring choice. The proof can keep diff capture in the
existing app checkpoint around the turn instead of making a framework artifact callback public.

### Proposed adapter seam

```ts
type AssistantEngine = {
  capabilities: {
    reattachLiveTurn: boolean;
    recoverHistory: boolean;
    restorePendingInteraction: boolean;
  };
  open(input: EngineSessionInput): Promise<EngineSessionRef>;
  start(input: EngineTurnInput): Promise<EngineTurn>;
  recover(input: EngineRecoveryInput): Promise<EngineRecoveryOutcome>;
};

type EngineRecoveryOutcome =
  | { kind: 'attached'; turn: EngineTurn }
  | { kind: 'restored'; turn: EngineTurn }
  | { kind: 'interrupted'; reason: string; effects: 'known' | 'uncertain' };

type EngineTurn = {
  updates: AsyncIterable<EngineTurnEvent>;
  respond(reply: ClaimedInteractionReply): Promise<void>;
  cancel(): Promise<void>;
};
```

`EngineTurnEvent` initially needs text deltas, a request that lowers to a typed Interaction,
usage observations, and a terminal outcome. Optional session context and provider quota/balance
reads can be added once tested across multiple engines. Keep provider accounts and model choice
in runtime configuration. Each student's own API key or provider login belongs outside the chat,
through trusted host setup. A new session can pick another binding when access or quota changes.

## Execution slices and acceptance

1. Agree on the public session and operation boundary and the built-in Conversation and Message
   schemas, access policies and extension points.
2. Complete the SQLite Data Graph work in plan 177 before migrating persistent local Wollok.ia
   conversations. Prove conversation and ordered Message persistence alongside Task Storage.
3. Extract a small seam in Wollok.ia and run the current OpenCode integration through it. Preserve
   the UI, progress, evidence, question history and diff. Add Antigravity as the first ACP-backed
   comparison, including the MCP input fallback.
4. Run the same seam against the host-owned LangGraph loop to prove durable pending-turn recovery.
   Decide how the Task runtime and private checkpoint cooperate. Reuse plan 170 tool projection or
   document the exact dependency before exposing public kit APIs.
5. Propose the minimal Ontahi API and app migration from that evidence. Update the existing Atlas
   shape and conformance matrix when the contract is agreed and proved.

- [ ] Both canonical prompts run through the same public Operation, with text, question, reply,
      final outcome and Git diff correlated to one run.
- [ ] Browser reconnect and host restart with a still-running engine can reattach where supported.
- [ ] A full engine restart either restores the original pending interaction or surfaces interruption
      without silently resending the turn. Run one recovery proof of each outcome.
- [ ] Duplicate, concurrent, unauthorized and stale replies have executable conformance cases.
      Recovery never claims an unverified workspace edit was rolled back.
- [ ] Each adapter proves its actual tool authority boundary. No app credential appears in the
      client protocol, prompt, or evidence.
- [ ] With SQLite Data Graph, reopen persistent Conversation and ordered Messages through the
      usual Entity APIs, with no Assistant-specific storage adapter. Reconcile the saved run association
      against Task Storage. Demonstrate migration of the local JSON state that the app still needs.
- [ ] Context and provider limits can be absent. Their availability does not affect sending,
      observing or answering an Interaction.

## Decisions to resolve in review

- What is the minimum built-in Conversation and Message schema? How can apps add related
  exercise fields without copying the supplied model?
- What is the minimum checkpoint protocol for a restartable adapter, and who persists the
  private correlation before the public Interaction becomes visible?
- Does `assistantTurn` belong in an opt-in package or beside durable Operation authoring? Which
  parts are already supplied by the existing operation binding and resource contracts?
- What is a recoverable error versus a terminal interruption, and which retained tool effects
  should be surfaced in Devtools?
- Which ACP event and effect mappings are reusable across compatible engines, and which require
  explicit per-engine capabilities or a model-facing MCP tool?

Move the plan to `next` after the design choices are agreed. Keep this matrix as the research
baseline, add links to reproducible consumer conformance when available, and record any new public
semantics in Atlas after the proof.
