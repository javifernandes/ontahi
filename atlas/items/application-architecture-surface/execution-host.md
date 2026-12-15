---
id: ontahi.execution-host
kind: concept
title: Execution Host
parent: ontahi.application-architecture-surface
status: active
horizon: now
supports:
  - ontahi.model.operation-invocation
  - ontahi.model.unit-of-work
  - ontahi.goal.execution-independence
relatedPlans:
  - ontahi://plans/179-browser-local-operation-runtime
---

## Definition

An Execution Host is the environment in which an Ontahí runtime interprets an
[[ontahi.model.operation-invocation|Operation Invocation]]. The host provides the
execution context and establishes the [[ontahi.model.unit-of-work|Unit of Work]] for
each top-level invocation. Node and the browser tab are the two hosts exercised in
the Gratitude Journal pilot.

```mermaid
flowchart LR
  Invocation["Operation Invocation"] -->|is interpreted by the runtime in| Host["Execution Host"]
  Host -->|establishes| Scope["Unit of Work"]
  Scope -->|is shared by| Nested["Nested Operations"]
```

## Host, transport, storage and authority

| Dimension       | Question                                                         | Gratitude Journal browser example                                                                                         |
| --------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Execution host  | Where does the runtime interpret the request?                    | In the browser tab in the original pilot.                                                                                 |
| Invocation path | How does the request reach the runtime?                          | Through the in-process Runtime Protocol transport in the original pilot.                                                  |
| Storage         | Where does the data live, and what guarantees apply?             | In-memory in the parity test. Later Journal configurations use browser-local storage, including SQLite in a SharedWorker. |
| Authority       | Who establishes the caller's execution identity and permissions? | The pilot uses a local identity.                                                                                          |

These are separate composition decisions. An in-process transport keeps the call
within the same process. Storage persistence and transaction support depend on the
configured provider.

## Evidence · Gratitude Journal

The [Plan 179 pilot](../../../plans/current/179-browser-local-operation-runtime.md)
ran the same immediate Domain Operation declarations in Node and the browser over
in-memory Data Graph. Both hosts reused the shared Core Unit of Work and Ref
materializer. The append and nested Operation shared an eligible lookup. Separate
top-level invocations received separate scopes. The pilot covers that immediate
execution path and explicit mutation reporting.
