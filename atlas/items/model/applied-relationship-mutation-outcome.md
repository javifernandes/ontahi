---
id: ontahi.model.applied-relationship-mutation-outcome
kind: concept
title: Applied Relationship Mutation Outcome
parent: ontahi.model.applied-mutation-outcome
typeOf: ontahi.model.applied-mutation-outcome
status: active
horizon: now
supports:
  - ontahi.model.applied-mutation-outcome
  - ontahi.model.relation
relatedPlans:
  - ontahi://plans/135-applied-mutation-outcomes-and-reactions
  - ontahi://plans/136g-portable-relationship-command-outcomes
---

## Definition

An Applied Relationship Mutation Outcome records which connection or ordering
changes the runtime applied to a [[ontahi.model.relation|Relation]]. It is the
`relationship-command` variant of
[[ontahi.model.applied-mutation-outcome|Applied Mutation Outcome]]. It carries the
canonical Command, the applied Delta, and the outcome's causal identity.

```mermaid
flowchart LR
  Relation["Relation"] -->|defines the edge for| Command["Relationship Command"]
  Command -->|when applied produces| Outcome["Applied Relationship Mutation Outcome"]
  Outcome -->|records added, removed or moved facts in| Delta["Relationship Delta"]
  Outcome -->|can trigger| Reaction["Reaction"]
```

## Example · Moving a task to another list

A `link` command assigns a new list through the task's to-one `list` Relation.
The Delta records both facts when the task already belongs to a different list.
Each fact identifies the Relation and both participants by
[[ontahi.model.ref|Ref]].

```json
{
  "kind": "applied-mutation-outcome",
  "mutationKind": "relationship-command",
  "command": {
    "kind": "relationship-command",
    "action": "link",
    "relation": {
      "sourceEntityName": "TodoItem",
      "fieldName": "list",
      "targetEntityName": "TodoList"
    },
    "source": { "kind": "entity-ref", "entityName": "TodoItem", "locator": { "id": "task-1" } },
    "target": { "kind": "entity-ref", "entityName": "TodoList", "locator": { "id": "today" } }
  },
  "delta": {
    "added": [
      {
        "relation": {
          "sourceEntityName": "TodoItem",
          "fieldName": "list",
          "targetEntityName": "TodoList"
        },
        "source": { "kind": "entity-ref", "entityName": "TodoItem", "locator": { "id": "task-1" } },
        "target": { "kind": "entity-ref", "entityName": "TodoList", "locator": { "id": "today" } }
      }
    ],
    "removed": [
      {
        "relation": {
          "sourceEntityName": "TodoItem",
          "fieldName": "list",
          "targetEntityName": "TodoList"
        },
        "source": { "kind": "entity-ref", "entityName": "TodoItem", "locator": { "id": "task-1" } },
        "target": { "kind": "entity-ref", "entityName": "TodoList", "locator": { "id": "inbox" } }
      }
    ]
  },
  "causality": { "outcomeId": "outcome-1", "rootOutcomeId": "outcome-1", "depth": 0 }
}
```

The removed fact tells a consumer which list lost a task. The requested Command
alone only names the destination.

## Membership and order

A to-one assignment or a many-to-many link or unlink records membership changes
in `added` and `removed`. Reordering a task within an ordered list keeps its
membership and records the move in `moved`. Each move carries the member and its
neighbor positions before and after the change.

```ts
type RelationshipDelta = {
  added: RelationshipFact[];
  removed: RelationshipFact[];
};

type OrderedRelationshipDelta = RelationshipDelta & {
  moved: OrderedRelationshipMove[];
};
```

The outcome's `mutationKind` covers all three Command forms. The nested
`command.kind` distinguishes `relationship-command`,
`many-to-many-relationship-command`, and `ordered-relationship-command`.

## Application and reactions

An idempotent assignment may return an applied outcome with an empty Delta.
A conditional command with `onMismatch: 'skip'` instead returns a
`not-applied` result without an outcome. Within a transaction, the Delta
describes what was applied in that scope. Registered
[[ontahi.model.reaction|Reactions]] run after commit.

When a Reaction applies another mutation, its child outcome links to the
parent through `parentOutcomeId` and shares the chain's `rootOutcomeId`.
A Reaction may also emit a separate [[ontahi.model.event|Domain Event]].
