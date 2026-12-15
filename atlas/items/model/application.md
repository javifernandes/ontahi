---
id: ontahi.model.application
kind: concept
title: Application
parent: ontahi.model
status: active
horizon: now
supports:
  - ontahi.application-architecture-surface
  - ontahi.independently-usable
relatedPlans:
  - ontahi://plans/71c-ontahi-application-module-composition
  - ontahi://plans/160-semantic-modules-composition-and-system-boundaries
  - ontahi://plans/100h-ontahi-portability-example-and-developer-guide
  - ontahi://plans/122-ontahi-developer-book
migratedFrom: bookops://atlas/model/application
sourceCommit: 67713696
---

## Definition

An Application composes a concrete Ontahí model with the runtime bindings used
to interpret it. The composed graph exposes bound Entities and Operations for
callers, reflection and generated clients.

```mermaid
flowchart LR
  Model["Entities, Relations and Operations"] -->|compose into| App["Application"]
  Bindings["Storage and runtime capabilities"] -->|supply bindings to| App
  App -->|exposes| Graph["Bound graph and Operations"]
  Host["Execution Host"] -->|runs| App
```

## Example · Composing Todo

```ts
const TodoApplication = ontahi({
  storage,
  entities: [TodoList, TodoItem],
});
```

## Host and bindings

Host adapters expose the graph through environments such as Express, Next.js,
a worker, a CLI or a test process. In Gratitude Journal, the browser host
composes the same immediate Operation declarations used in the Node parity
harness. Each [[ontahi.execution-host|Execution Host]] supplies execution context
and runtime capabilities. See the
[Plan 179 pilot](../../../plans/current/179-browser-local-operation-runtime.md).

## Binding the graph

Application composition prepares the complete Entity catalog before binding operations. That makes
nominal/cyclic references, conventional storage mappings, reflection, codegen, and operation
discovery consequences of one model instead of independently assembled registries.

## Semantic Module direction

The current composition API assembles Entities and runtime bindings. The shaping
[[ontahi.model.semantic-module|Semantic Module]] concept adds
semantic ownership, grouped contributions, cross-Module dependencies, and attributed extensions
without equating an Application Module with a code package or deployment. The Application remains
the complete composed graph; Modules are named contributions to it.
