# 142k. Browser-local Durable Operation Recovery

Status: backlog

Canonical ID: `ontahi://plans/142k-browser-local-durable-operation-recovery`

Parent plan: [142h. Distributed Execution Topologies](142h-distributed-execution-topologies.md)

Related plan: [142i. MessagePort And SharedWorker Browser Runtime](../current/142i-messageport-and-sharedworker-browser-runtime.md)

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

- [ ] A run and checkpoint survive termination of every client and worker.
- [ ] Reopening claims and resumes one pending run without duplicate successful effects.
- [ ] Progress is observable before closing and after reconnecting.
- [ ] Cancellation and stale/exclusive claims have explicit outcomes.
- [ ] IndexedDB atomicity and eviction limitations are documented and tested where controllable.
- [ ] Reused Durable Operation semantics are distinguished from browser-specific concessions.
