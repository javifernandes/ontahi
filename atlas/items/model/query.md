---
id: ontahi.model.query
kind: concept
title: Query
parent: ontahi.model
status: active
horizon: now
supports:
  - ontahi.model.selection
  - ontahi.data-graph-execution-routing
relatedPlans:
  - bookops://plans/55-runtime-agnostic-data-graph-and-pluggable-adapters
  - ontahi://plans/116-ontahi-selection-model
  - ontahi://plans/121-ontahi-direct-postgres-adapter
  - ontahi://plans/128-ontahi-data-graph-execution-bridge
  - ontahi://plans/128h-observable-query-runtime-and-durable-progress
  - ontahi://plans/122-ontahi-developer-book
migratedFrom: bookops://atlas/model/query
sourceCommit: 67713696
---

## Definition

A Query describes a read over a [[ontahi.model.entity|population of Entities]].
A [[ontahi.model.selection|Selection]] supplies membership. The Query specifies
which data to return and can ask for a projection, count, ordering or limit.
Its program uses model concepts that a bound runtime can interpret across storage providers.

```mermaid
flowchart LR
  Entity["Entity"] -->|defines the population| Selection["Selection"]
  Selection -->|supplies membership to| Query["Query"]
  View["View"] -->|adds a materialization shape to| Query
  Query -->|requests a read through| Routing["Data Graph execution routing"]
```

Explore [[ontahi.model.selection|Selection]], [[ontahi.model.view|View]], and
[[ontahi.data-graph-execution-routing|Data Graph Execution Routing]].

## Membership and read shape

A Selection describes which instances qualify. Read shaping controls the
materialized result. For example, ordering or taking the first row leaves an
exact-one membership requirement in force. A [[ontahi.model.view|View]] gives
a reusable name to a nested materialization shape containing Fields and Relations.

```ts
const openItems = TodoItem.selection(item => item.completed.eq(false));

await openItems
  .select(item => ({ id: item.id, title: item.title }))
  .orderBy(item => item.title)
  .run();
```

## Execution and placement

Executing a bound Query asks its runtime to interpret the read. Depending on the
application's placement, that may use a local adapter or send a Graph Read to a
remote runtime. The same membership and read shape describe both paths. The
receiving runtime enforces the policy that applies to the read.

## Running, streaming and observing

| Method      | Result                                                                                        |
| ----------- | --------------------------------------------------------------------------------------------- |
| `run()`     | The result of one execution.                                                                  |
| `stream()`  | Rows from one execution.                                                                      |
| `observe()` | Repeated complete results as the current value changes, where supported by the bound runtime. |

In-memory notifications, database triggers or change capture, provider-native subscriptions,
workflow streams, and polling adapters can drive observation without entering the Query program.

Query observation describes current state and may coalesce changes before reevaluation. It is not
an Event declaration, provider changefeed, audit log, or promise that every intermediate mutation
will be delivered. Remote transports project the observation capability while preserving Query
identity, authority, cancellation, and source guarantees.

## Remote observation and client cache

The Runtime Protocol WebSocket projection transports the same Graph Read program in `run` mode and
pushes sequenced complete arrays. On the browser side, a Runtime Graph client reconciles each array
through the Graph Client Cache by Entity identity before the observation yields it. Ordinary
`useGraphQuery` reads remain finite; choosing a public React lifecycle for live Queries is a
separate API decision rather than an implicit subscription.
