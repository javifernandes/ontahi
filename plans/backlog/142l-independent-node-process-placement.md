# 142.3 Independent Node Process Placement

Status: backlog

Canonical ID: `ontahi://plans/142l-independent-node-process-placement`

Parent plan: [Distributed Execution Topologies](142h-distributed-execution-topologies.md)

Depends on: [142.2 Node Worker Operation Placement](../current/142j-node-worker-operation-placement.md)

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

- [ ] The same parity scenario passes against a receiver with a separate process identity.
- [ ] Stopping the receiver produces an explicit unavailable outcome. Losing a reply after
      dispatch remains an ambiguous outcome and does not trigger automatic replay or fallback.
- [ ] The experiment documents receiver authority and the UnitOfWork and storage guarantees
      preserved across the process boundary.
