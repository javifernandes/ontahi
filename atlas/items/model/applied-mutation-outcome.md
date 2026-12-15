---
id: ontahi.model.applied-mutation-outcome
kind: concept
title: Applied Mutation Outcome
parent: ontahi.model.value
typeOf: ontahi.model.value
status: active
horizon: now
supports:
  - ontahi.model.command
  - ontahi.model.domain-operation
  - ontahi.model.operation-invocation
relatedPlans:
  - ontahi://plans/131-relationship-semantics
  - ontahi://plans/135-applied-mutation-outcomes-and-reactions
  - ontahi://plans/132-durable-invocation-identity-and-idempotency
  - ontahi://plans/136g-portable-relationship-command-outcomes
---

## Definition

An Applied Mutation Outcome records what the runtime applied for a semantic
[[ontahi.model.command|Command]]. It carries the original Command, the resulting
Delta, and the identity of the outcome within a chain of changes.

```mermaid
flowchart LR
  Command["Command"] -->|requests a change| Runtime["Runtime"]
  Runtime -->|records what it applied| Outcome["Applied Mutation Outcome"]
  Outcome -->|contains| Delta["Delta"]
  Outcome -->|can trigger| Reaction["Reaction"]
  Reaction -->|can emit| Event["Domain Event"]
  Reaction -->|can request| Command
```

## Example · Creating a TodoItem

The Command requests one new item. The Delta records the created item under
`created`. This outcome starts its own causal chain, so `outcomeId` and
`rootOutcomeId` coincide and `depth` is zero.

```json
{
  "kind": "applied-mutation-outcome",
  "mutationKind": "entity-mutation-command",
  "command": {
    "kind": "entity-mutation-command",
    "action": "create",
    "entityName": "TodoItem",
    "values": { "id": "todo-1", "title": "Buy milk" }
  },
  "delta": {
    "created": [
      {
        "entityName": "TodoItem",
        "ref": { "kind": "entity-ref", "entityName": "TodoItem", "locator": { "id": "todo-1" } },
        "values": { "id": "todo-1", "title": "Buy milk" }
      }
    ],
    "updated": [],
    "deleted": []
  },
  "causality": { "outcomeId": "outcome-1", "rootOutcomeId": "outcome-1", "depth": 0 }
}
```

## Variants

Applied Mutation Outcome is a discriminated union. Every variant
shares `kind: 'applied-mutation-outcome'`, causal identity, the exact semantic Command, and the
resulting Delta. `mutationKind` selects the variant whose Command and Delta contracts apply.

| Variant                                                                                       | Discriminator             | Command                 | Delta                                            |
| --------------------------------------------------------------------------------------------- | ------------------------- | ----------------------- | ------------------------------------------------ |
| [[ontahi.model.applied-relationship-mutation-outcome\|Applied Relationship Mutation Outcome]] | `relationship-command`    | Relationship Command    | Relationship Delta or Ordered Relationship Delta |
| [[ontahi.model.applied-entity-mutation-outcome\|Applied Entity Mutation Outcome]]             | `entity-mutation-command` | Entity Mutation Command | Entity Mutation Delta                            |

TypeScript uses `mutationKind` to determine which Delta a consumer receives:

```ts
type AppliedMutationOutcome = AppliedRelationshipMutationOutcome | AppliedEntityMutationOutcome;

function readDelta(outcome: AppliedMutationOutcome) {
  if (outcome.mutationKind === 'entity-mutation-command') {
    return outcome.delta.created; // EntityMutationFact[]
  }

  return outcome.delta; // RelationshipDelta | OrderedRelationshipDelta
}
```

## Reactions and causality

Exact Entity Mutation Commands now contribute created, updated, and deleted Entity facts. This
includes Association Entities: creating an association produces an ordinary Entity outcome that may
feed further Reactions without requiring a special public Entity subtype or per-application
lifecycle plumbing.

A [[ontahi.model.reaction|Reaction]] can consume either variant and yield declarative follow-up intents such as another
Command, an Operation Invocation, or a Domain Event. This keeps follow-up behavior generic while
leaving topology on Relation and invariant-preserving coordination inside Operation.

A child mutation caused by a Reaction carries its parent's `rootOutcomeId`,
sets `parentOutcomeId` to its parent's `outcomeId`, and increments `depth`.

Post-application reaction failure does not mean that the parent mutation was rolled back. Durable
acceptance, retry, and idempotency require explicit runtime capabilities and Plan 132's identity
model.

## Application and commit

Provider and remote Relationship Command execution expose an explicit result envelope. Applied
commands return `{ status: 'applied', delta }`; a conditional command authored with
`onMismatch: 'skip'` may return `{ status: 'not-applied', diagnostic }`. An applied idempotent empty
delta is therefore not confused with a stale transition. Default conditional mismatch remains a
typed failure.

Application-bound Relationship Commands enrich the applied variant as
`{ status: 'applied', outcome, reactions }`. The not-applied variant creates no Applied Mutation
Outcome and runs no Reactions. When execution belongs to an outer Data Graph transaction,
`applied` first describes transaction-local application rather than a premature commit claim.
Registered Reactions are interpreted only after that transaction commits; rollback publishes
neither their effects nor their execution evidence.
