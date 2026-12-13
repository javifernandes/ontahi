# 142i. MessagePort And SharedWorker Browser Runtime

Status: done

Canonical ID: `ontahi://plans/142i-messageport-and-sharedworker-browser-runtime`

Parent plan: [142h. Distributed Execution Topologies](../backlog/142h-distributed-execution-topologies.md)

Shapes: [Execution Topology](../../atlas/items/application-architecture-surface/execution-topology.md),
[Runtime Protocol](../../atlas/items/application-architecture-surface/runtime-protocol.md), and
[Runtime Transport](../../atlas/items/application-architecture-surface/runtime-transport.md).

Roadmap position: **142.1**

## Objective and closure criterion

**Objective.** Give the existing Gratitude Journal two interchangeable browser hosts.

**Closure.** Two real tabs share one worker-owned journal and IndexedDB binding. The same scenario passes in-process, and the remaining tab can still read and write after the first disconnects.

## Summary

Run the existing Gratitude Journal Browser Runtime inside a real `SharedWorker` and connect two
independent tabs through a reusable MessagePort Runtime Transport. Preserve the Journal Entity,
Operation implementations, IndexedDB adapter, UI-facing Operation client, Runtime Protocol
families, and Devtools diagnostic contracts. Switching between in-process and SharedWorker modes
must be a composition change.

This experiment proves **multiple clients sharing one runtime**. It does not yet distribute one
application across multiple runtime instances.

## Research / Evidence

PR #430 supplies the control topology. `createBrowserApplication(...)` currently constructs the
graph, bindings, persistence, dispatcher, and an in-process `RuntimeTransport` in one function.
Core already supplies portable envelopes, family validation, a transport-neutral dispatcher,
transport routing, abort options, and execution observers. Devtools instruments a
`RuntimeTransport` and therefore should not need a SharedWorker-specific diagnostic protocol.

The missing seams are:

1. a reusable browser application host/receiver independent from its client transport;
2. a request-correlated MessagePort transport with lifecycle and abort behavior;
3. a SharedWorker entrypoint that owns one application instance and accepts several ports;
4. explicit client connection/runtime identity evidence that does not grant authority.

## Architecture in both browser deployments

```mermaid
flowchart LR
    subgraph Tab["In-process deployment · one tab"]
        UI["Journal UI + Devtools"] -->|"In-process transport"| R["Browser Runtime + dispatcher"]
        R --> G["Data Graph · JournalEntry"]
    end
    G --> DB[("IndexedDB")]
    subgraph Shared["SharedWorker deployment"]
        A["Tab A · Journal UI"]
        B["Tab B · Journal UI + Devtools"]
        subgraph Worker["SharedWorker"]
            W["Browser Runtime + dispatcher"]
            W --> WG["Data Graph · JournalEntry"]
        end
        A -->|"MessagePort"| W
        B -->|"MessagePort"| W
    end
    WG --> WDB[("IndexedDB · one worker-owned binding")]
```

Both deployments bind the same `JournalEntry` declaration and the same `writeEntry` and
`appendGratitude` implementations inside the runtime. The diagram shows alternative mounts.

## Proposed Form

Illustrative composition, not a frozen API:

```ts
const journal =
  deployment === 'shared-worker'
    ? connectJournal(messagePortTransport(sharedWorker.port))
    : connectJournal(inProcessTransport(createJournalHost()));
```

```mermaid
sequenceDiagram
    participant A as Tab A
    participant B as Tab B
    participant W as SharedWorker Runtime
    participant DB as IndexedDB

    A->>W: Runtime Protocol invoke(writeEntry)
    W->>DB: Commit Entity rows
    W-->>A: invocation-result
    B->>W: Runtime Protocol graph.read
    W-->>B: same JournalEntry
    A--xW: disconnect
    B->>W: invoke(appendGratitude)
    W-->>B: invocation-result
```

## Scope

1. Extract runtime host construction from the in-process client binding without broadening the
   public browser API prematurely.
2. Implement request/response MessagePort transport over existing Runtime Protocol envelopes.
3. Define request correlation, structured-clone validation, duplicate response handling, abort,
   disconnect, unknown message, and teardown behavior.
4. Keep browser and Node bindings thin enough that one adapter conformance suite can later exercise
   both environments.
5. Mount one Gratitude Journal runtime in a SharedWorker and connect at least two real tabs.
6. Preserve diagnostic instrumentation and expose minimal runtime/client identity evidence.
7. Document browser support and lifecycle limitations honestly.

## Non-Goals

1. No Operation placement across runtime instances.
2. No worker pool, scheduling, service discovery, or deployment DSL.
3. No guaranteed execution after every tab closes.
4. No durable Operation checkpoint or recovery contract.
5. No graph replication, distributed transaction, or cross-origin SharedWorker.
6. No second worker-specific semantic protocol.

## Execution Slices

### 142.1.1 Browser host and MessagePort

**Objective.** Make the journal receiver reachable through the existing Runtime Protocol over
both in-process transport and linked MessagePorts.

**Closure.** One scenario passes through both transports. Linked-port conformance covers
correlation, malformed replies, abort, disconnect, and cleanup.

1. **Host seam:** extract the dispatcher-bearing browser receiver and keep the current in-process
   topology passing unchanged.
2. **MessagePort conformance:** exercise request/result, correlation, failure, malformed messages,
   abort, disconnect, and cleanup against linked ports.

The Journal supports `?transport=message-port` as a linked-port composition in one tab.
Its Operations and Graph Reads use the same Runtime Protocol dispatcher in both modes.
Caller abort and timeout settle the exchange without cancelling already admitted work.

Verified the production build in Chromium in both modes. Each mode created an entry, appended
a gratitude, and recovered both in order after reload. The automated parity suite also covers
duplicate-entry rejection and Ref materialization. Linked-port tests cover reversed and
duplicate replies, malformed replies, abort, and explicit peer teardown.

### 142.1.2 SharedWorker and multi-tab proof

Chromium production-build evidence: two tabs showed the same worker runtime ID. Tab B observed
one pending Operation during an opt-in 3.5-second delay. Closing tab A before dispatch still
allowed the worker to commit the entry. Tab B saw it, appended another gratitude, and recovered
both after reload. A demo-only BroadcastChannel carries counts and refresh revisions. Runtime
Protocol carries reads and invocations over MessagePort. Local Devtools Activity records exchanges from the current tab.

The Activity panel also offers a Shared runtime view. It polls the versioned
`runtime.activity` inspection family over the observer tab's port. The worker returns active
Operations and up to 32 terminal outcomes, with runtime-owned execution IDs. The Journal projects
only its date or entry locator, a redaction marker for gratitude text, and a safe outcome summary.
The worker measures duration from admission through completion, including the demo delay. Raw
payloads and failure details stay at the original exchange. The polling lifetime follows the
Shared view and the worker retains execution state across caller disconnects while it stays alive.

**Objective.** Mount one journal receiver in a SharedWorker and let independent tabs use it.

**Closure.** Two tabs identify the same runtime and see each other's committed changes. The
remaining tab continues after its peer disconnects, and Devtools shows the semantic exchanges.

3. **SharedWorker host:** instantiate the Journal once, accept several ports, and retain one
   IndexedDB owner.
4. **Multi-tab proof:** run one browser scenario across two tabs and keep operating after the first
   tab closes.
5. **Devtools evidence:** observe traffic and client connect/disconnect without bypassing the
   instrumented `RuntimeTransport`.
6. **Decision:** record which adapter surface is portable to Node and which bindings remain
   environment-specific.

## Verification

- [x] The existing in-process Journal scenario remains unchanged and is the control topology.
- [x] In-process and SharedWorker modes use identical domain declarations and Operation
      implementations.
- [x] The UI-facing client changes only through composition and receives equivalent supported
      outcomes in both modes.
- [x] Two independent tabs read and mutate one shared graph and IndexedDB-backed Journal.
- [x] Closing the invoking tab does not terminate the runtime while another client remains.
- [x] Runtime Protocol correlation prevents responses from crossing concurrent client requests.
- [x] Linked-port tests cover malformed and duplicate replies, abort and peer teardown. Late
      replies for settled exchanges are ignored.
- [x] Devtools observes the same semantic exchanges without a parallel diagnostic channel.
- [x] Two independent browser tabs report a common runtime ID and exchange committed writes.
- [x] A real-browser test records SharedWorker support and lifecycle constraints.

## Closure

The production Chromium proof in [the Journal browser test](../../examples/gratitude-journal/test/sqlite-opfs.mjs)
covers the IndexedDB SharedWorker, two independent tabs, and writes after caller disconnect.
[MessagePort tests](../../packages/runtime-browser/src/transport/message-port.test.ts) exercise
transport behavior. The same adapter supports the Node proof in
[142.2](142j-node-worker-operation-placement.md). Recovery after the worker exits belongs to
[142.4](../current/142k-browser-local-durable-operation-recovery.md).

## Follow-up questions

1. Should the first graph observation proof use Runtime Protocol `graph.observe`, explicit refresh,
   or only request/response plus existing local observation?
2. Which execution diagnostics belong on the response metadata versus a separate read-only runtime
   reflection stream?
3. Does Vite need a dedicated worker build entry or can the example keep host assembly explicit?
4. When the last client disconnects, should the host remain idle, close storage, or leave lifecycle
   entirely to the browser in this slice?
