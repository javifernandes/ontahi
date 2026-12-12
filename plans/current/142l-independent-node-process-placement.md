# 142.3 Independent Node Process Placement

Status: current

Canonical ID: `ontahi://plans/142l-independent-node-process-placement`

Parent plan: [Distributed Execution Topologies](../backlog/142h-distributed-execution-topologies.md)

Depends on: [142.2 Node Worker Operation Placement](142j-node-worker-operation-placement.md)

## Objective

Repeat the selected Operation placement experiment with an independently started Node receiver.
Reuse an existing Runtime Protocol network adapter and keep the domain, implementation, and
storage binding from the thread experiment.

## Architecture

```mermaid
flowchart LR
    UI["Client"] --> Main["Main Node process · caller Operation"]
    Main -->|"Runtime Protocol over HTTP"| Receiver["Independent Node process · selected Operation"]
    Main --> DB[("Shared graph storage")]
    Receiver --> DB
```

## Closure criterion

- [x] The same parity scenario passes against a receiver with a separate process identity.
- [x] Stopping the receiver produces an explicit unavailable outcome. Losing a reply after
      dispatch remains an ambiguous outcome and does not trigger automatic replay or fallback.
- [x] The experiment documents receiver authority and the UnitOfWork and storage guarantees
      preserved across the process boundary.

## Experiment

The existing fixture composes `Submission.submit → Submission.evaluate` in-process, in a
Node worker, or in a child process with its own PID and SQLite connection. The process mounts the
existing Express Runtime Protocol handler on an ephemeral loopback address. A per-mount fixture
credential is established outside the semantic envelope and checked at the receiver. IPC reports
readiness and execution evidence. Operation requests and results travel over HTTP.

The graph write belongs to the child invocation. The caller has no shared transaction with the
child. The fault-injection case destroys the HTTP response after the dispatcher returns success.
The caller gets an unavailable outcome, while an independent read confirms the committed grade.
The fixture performs no replay or alternate placement on this path.

Run the Node 24 transport proof with `pnpm --filter @ontahi/runtime-browser test:node-message-port`
after building its workspace dependencies.
