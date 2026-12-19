# 182. Provider-Neutral Agent Runs And Monitoring

Status: research

Canonical ID: `ontahi://plans/182-provider-neutral-agent-runs-and-monitoring`

Shapes: [Agent Run](../../atlas/items/model/agent-run.md),
[Durable Operation](../../atlas/items/model/durable-operation.md), and
[Runtime Observability](../../atlas/items/application-architecture-surface/runtime-observability.md).

Related plans:

1. [178. Assistant Sessions And Adapters](../current/178-assistant-sessions-and-adapters.md)
2. [170. Model Tool Projection And Agentic Operation Execution](../next/170-model-tool-projection-and-agentic-operation-execution.md)
3. [146d. Versioned Durable Operation Observation Protocol](../done/146d-versioned-durable-operation-observation-protocol.md)
4. [146e. Runtime Transport Durable Observation](../done/146e-runtime-transport-durable-observation.md)
5. [162. Operation Execution Resilience](../done/162-operation-execution-resilience.md)
6. [`Atlas 166. Provider-Neutral Agent Runtime POC`](atlas://plans/166-provider-neutral-agent-runtime-poc)

## Summary

Define how an Ontahí application starts, observes, steers, approves, cancels, recovers, and explains
one bounded delegation to an external or embedded agent runtime without importing that runtime's
session protocol into the application model. Reuse durable Operation and Task Run identity wherever
they already own lifecycle semantics. Introduce Agent Run only as the provider-neutral projection
that correlates an Ontahí run with opaque runtime sessions, turns, actions, artifacts, usage, and
terminal evidence.

Atlas is the first background-agent consumer. It wants to launch implementation work from a Plan,
show current work on a board, surface decisions, relate Pull Requests and checks, and preserve
evidence. Those product meanings remain Atlas-owned. Ontahí owns only the reusable execution and
monitoring capability that another application could compose with OpenAI Agents API, Codex App
Server, ACP, LangGraph, a local engine, or a future non-OpenAI runtime.

## Context

Plan 178 already owns participant-facing Assistant conversations, ordered Messages, typed input
Interactions, engine adapters, and turn recovery. It deliberately excludes background autonomy.
Plan 170 owns semantic capability projection inside a model-backed Operation. Neither plan defines
the application-facing control plane for a delegated agent that may outlive one browser connection,
require supervision, produce artifacts, and continue through several provider turns.

Ontahí already has most of the canonical lifecycle vocabulary: Operation Invocation, Durable
Operation, Task Run, progress, typed waiting Interactions, cancellation, terminal outcomes,
resource evidence, Task Subjects, Runtime Protocol observation, and Devtools Activity. A new agent
abstraction must compose these concepts rather than create a parallel job system with renamed
states.

Atlas Plan 166 supplies executable consumer evidence. Its first POC defines a small `AgentRuntime`
boundary and an OpenAI Agents API adapter. One OpenAI-hosted run created a file, read it back, and
completed with opaque session and turn references. The adapter proved that session idle, stream
closure, subagent completion, and root-turn completion are different facts. It also observed a
terminal event without usage, demonstrating that monitoring needs reconciliation rather than
invented zeroes.

## Core Distinctions

1. **Application work request** states what the application authorizes and why. It is not a provider
   prompt transcript.
2. **Task Run** is Ontahí's canonical durable execution identity and lifecycle when the work is a
   Durable Operation.
3. **Agent Run** is the normalized monitoring projection for one delegated execution. It may point
   to a Task Run and one or more opaque runtime turns; it is not automatically a new persistence
   primitive.
4. **Runtime session** is an adapter-private continuation identity. It is not an Atlas Session,
   Ontahí Task Run, conversation, or semantic participant.
5. **Runtime event** is provider evidence. It becomes canonical progress, wait, usage, or outcome
   only after bounded translation and correlation.
6. **Terminal runtime status** says what the provider reports. It does not prove that every tool
   call succeeded or that application acceptance criteria were met.
7. **Monitoring projection** presents lifecycle and bounded evidence. Full provider traces, token
   deltas, prompts, credentials, and private reasoning do not become application state by default.
8. **Runtime adapter** is a reusable integration boundary, not an exclusive agent process. It may
   start several isolated runtime sessions concurrently.
9. **Agent definition** is reusable configuration such as model, instructions, and tools. Sharing
   it does not imply shared conversation state, environment, authority, or Agent Run identity.
10. **Input intent** distinguishes queued continuation, active-turn steering, and isolated fork.
    Adapters must not collapse these behaviors into an ambiguous `send` operation.

## Scope

1. Define a provider-neutral adapter seam for starting, observing, continuing, cancelling, and
   recovering one delegated run.
2. Map normalized lifecycle to existing Task Run status, progress, waiting Interactions, Resource
   evidence, failures, cancellation, and final output where those contracts apply.
3. Keep provider session, turn, item, event, tool-call, trace, and artifact IDs opaque and scoped to
   their adapter.
4. Define capabilities for live streaming, post-terminal reconciliation, steering, approval,
   cancellation, history recovery, pending-action recovery, and artifact retrieval.
5. Define monitoring snapshots suitable for Runtime Protocol, React, Devtools, CLI, and application
   boards without prescribing one UI.
6. Preserve root-agent, subagent, attempt, runtime turn, tool call, and Ontahí invocation identity
   without flattening them.
7. Normalize best-effort usage, spend, latency, and provider limits as Resource evidence with
   provenance and completeness.
8. Prove the boundary with OpenAI Agents API first, then contrast one non-OpenAI or self-managed
   runtime before promoting a public package API.
9. Use Atlas as consumer evidence while keeping Plan, board, Pull Request, CI, and evidence-binding
   vocabulary out of Ontahí packages.
10. Define concurrency and admission semantics separately for adapter capacity, provider session
    turns, subagent work, and application resources.

## Non-Goals

1. No universal autonomous-agent product, task board, coding workflow, or Pull Request manager.
2. No replacement for Durable Operation, Task Storage, Operation Interaction, Runtime Protocol, or
   Assistant Conversation and Message.
3. No universal provider transcript, private reasoning record, tool-call AST, or artifact schema.
4. No promise that a provider's completed status establishes application-level acceptance.
5. No common filesystem, Git, shell, browser, credential, or network authority in the first proof.
6. No cross-provider migration of a live runtime session.
7. No provider SDK dependency in `@ontahi/core`; adapters belong in focused packages or hosts.
8. No automatic retry of uncertain external effects or action delivery.

## Proposed Form

The first proof should remain internal until two runtimes validate the shape:

```ts
type AgentRuntimeCapabilities = {
  liveObservation: boolean;
  terminalReconciliation: boolean;
  steering: boolean;
  approval: boolean;
  cancellation: boolean;
  recoverHistory: boolean;
  recoverPendingAction: boolean;
  artifacts: boolean;
  concurrentRuns: boolean;
  inputIntents: readonly ('queue' | 'steer')[];
};

type AgentRuntime = {
  capabilities: AgentRuntimeCapabilities;
  start(input: AgentStartInput): Promise<AgentRuntimeRun>;
  recover(input: AgentRecoveryInput): Promise<AgentRecoveryOutcome>;
};

type AgentRuntimeRun = {
  locator: JsonValue;
  events: AsyncIterable<AgentRuntimeEvent>;
  send?(input: AgentRunInput & { intent: 'queue' | 'steer' }): Promise<'accepted' | 'uncertain'>;
  cancel?(): Promise<'accepted' | 'uncertain'>;
};
```

`locator` is serializable server-only adapter state. Public protocol projections expose Ontahí run
identity, normalized lifecycle and authorized evidence, never the locator or credentials.

Starting two runs through one `AgentRuntime` does not imply that they share context. Each start must
return an independently owned locator unless the caller explicitly continues an existing run. A
runtime lacking concurrent or isolated sessions exposes that restriction through capabilities and
admission; it must not multiplex unrelated work through one shared context.

Only one root turn may be active in some provider sessions. Input delivered during that turn may
steer it rather than create a later turn, while other providers may queue or reject it. Ontahí
therefore preserves `queue` and `steer` as different requested intents. A fork is a new Task/Agent
Run and locator, not another input mode on the existing run.

Runtime concurrency is distinct from application-resource concurrency. Independent sandboxes can
still contend for the same repository branch, database row, deployment, device, or external side
effect. Durable admission should compose application-supplied concurrency keys or resource leases
instead of teaching the generic adapter about Git or Atlas Plans.

### Lifecycle mapping

```text
application invokes Durable Operation
  -> Task Runtime admits Task Run
  -> Agent adapter starts or recovers runtime work
  -> provider events translate to bounded Task progress
  -> action requiring a participant becomes typed Interaction waiting
  -> usage and spend become Resource evidence with completeness
  -> provider terminal event triggers reconciliation
  -> Task Run completes, fails, cancels, or reports interruption/uncertainty
  -> monitoring surfaces observe the same canonical run
```

An adapter may observe provider states such as preparing an environment, queued, idle, or requiring
an environment connection. Ontahí should not copy every state into Task Run. It should project the
smallest stable lifecycle and retain additional bounded diagnostics when they help supervision.

### Monitoring snapshot

A first monitoring projection should be derivable from existing run contracts plus bounded agent
evidence:

```ts
type AgentRunSnapshot = {
  run: TaskRunRef;
  status: 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
  phase?: string;
  attention?: { kind: 'interaction' | 'approval' | 'connection'; ref?: string };
  activity?: readonly AgentActivitySummary[];
  usage?: ResourceEvidence;
  terminal?: { runtimeStatus: string; acceptance: 'unverified' | 'verified' | 'failed' };
};
```

This shape is illustrative. The proof must determine which fields already belong to generic Task
progress, which belong to a reusable Agent projection, and which remain Atlas application data.

## Execution Slices

### Slice 1 — consumer evidence and contract comparison

- [x] Record the Atlas OpenAI-hosted smoke proof and its lifecycle distinctions.
- [ ] Add post-terminal Turn retrieval to reconcile best-effort usage and measured latency.
- [ ] Exercise one follow-up turn, one action-required outcome, cancellation, and interrupted stream.
- [ ] Start two concurrent OpenAI-hosted runs and verify distinct session, turn, environment, and
      conversation identity.
- [ ] Exercise queued continuation separately from explicit active-turn steering.
- [ ] Compare the resulting contract with Plan 178's `AssistantEngineTurn` and existing Task Run
      observation before adding a public API.

### Slice 2 — Ontahí internal vertical

- [ ] Implement an internal adapter seam around one Durable Operation fixture.
- [ ] Translate provider progress, action-required, terminal outcome, and usage into existing Task
      runtime contracts.
- [ ] Prove reconnect and post-terminal reconciliation without replaying accepted work.
- [ ] Prove admission can limit a shared application resource without forcing unrelated runs to
      share one runtime session.
- [ ] Show the same run through Runtime Protocol and Devtools using bounded evidence.
- [ ] Verify provider-neutral telemetry span parentage, latency, and terminal outcomes.

### Slice 3 — second runtime and promotion decision

- [ ] Implement or adapt one non-OpenAI/self-managed runtime against the same fixture.
- [ ] Compare capability negotiation, recovery, actions, cancellation, usage, and artifacts.
- [ ] Extract the smallest stable public contract and focused adapter package only if both proofs
      use it without provider-shaped conditionals in Core.
- [ ] Feed the promoted capability back into Atlas's `Implement with an agent` vertical.

## Verification

- [ ] Idle, stream closure, subagent completion, root completion, failure, cancellation, and
      action-required remain distinct executable cases.
- [ ] A root terminal event is reconciled before the Task Run reports its final normalized outcome.
- [ ] Missing usage stays unknown; it is never reported as zero.
- [ ] Reconnect or recovery never resends accepted work without an explicit idempotency contract.
- [ ] Approval and participant input remain typed, authorized waits rather than chat conventions.
- [ ] Monitoring exposes bounded status and evidence without prompts, credentials, private
      reasoning, or unrestricted provider traces.
- [ ] At least two runtimes exercise the promoted seam.
- [ ] Atlas can render its product-specific board from the generic observation without importing
      Atlas concepts into Ontahí.
- [ ] Concurrent runs do not share provider context or locators, and same-session input preserves
      explicit queue versus steer intent.

## Decisions

1. Agent monitoring is a reusable Ontahí runtime capability; the application owns what the agent
   is working on and how that work appears in its product.
2. Reuse Task Run as canonical durable lifecycle before introducing another execution store.
3. Treat provider session and turn IDs as opaque adapter correlation.
4. Separate runtime completion from application acceptance evidence.
5. Keep the full event firehose in provider observability unless a bounded fact pays rent in
   recovery, supervision, or evidence.
6. Keep Plan 178 focused on participant-facing Assistant conversations. Background delegated work
   may use its engine lessons and Interaction contracts without becoming a Conversation.
7. A runtime adapter is reusable across concurrent Agent Runs; isolation belongs to each run's
   locator and environment, not to constructing one adapter instance per agent.
8. Preserve queue, steer, and fork as distinct intents. Applications choose defaults; adapters
   report unsupported semantics rather than approximating them silently.
9. Govern provider quotas and shared application resources independently. Runtime-session
   isolation does not eliminate contention over external effects.

## Open Questions

1. Is Agent Run ultimately a reusable View over Task Run plus runtime evidence, a specialized
   Durable Operation, or a distinct model concept?
2. Does steering append input to one run, start another Task step, or invoke a child Operation?
3. Which provider actions map to participant Interactions, host approvals, connection requirements,
   or adapter-private waits?
4. How much activity history belongs in Task progress versus a separate bounded observation log?
5. How should a runtime completion be evaluated against application acceptance criteria without
   making evaluation provider-specific?
6. Which artifact references can be portable without imposing a universal storage system?
7. Should generic admission reuse Task Runtime concurrency keys, Resource authority leases, or a
   smaller composition of both?
8. Which concurrency limits are discoverable provider capabilities versus host policy and dynamic
   quota evidence?

## Closure / Evolution

Not closed. Atlas Plan 166 is the first adoption proof. The next checkpoint is post-terminal usage
reconciliation plus one action-required or continuation case before implementing an Ontahí package
surface.

### 2026-12-18 — concurrency and session isolation checkpoint

Atlas's product exploration exposed an important boundary: one runtime adapter can start many
Agent Runs, while each independent run owns a distinct provider session, context, and environment.
Concurrent runs therefore do not steer or interrupt each other. Steering is a same-session,
active-root-turn behavior; a queued continuation and a new isolated fork are different intents.

Ontahí must model provider capacity, per-session turn serialization, and contention over application
resources as separate concerns. Provider rate limits or host budgets may queue otherwise isolated
runs. Application-supplied concurrency keys or leases may serialize work targeting one mutable
resource without coupling the generic contract to repositories or another product domain.
