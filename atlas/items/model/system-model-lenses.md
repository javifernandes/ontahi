---
id: ontahi.model.system-model-lenses
kind: concept
title: System Model Lenses
parent: ontahi.model
status: shaping
horizon: later
supports:
  - ontahi.model
  - ontahi.model.semantic-module
  - ontahi.model.semantic-program-kernel
relatedPlans:
  - ontahi://plans/154-semantic-program-kernel-and-distributed-evaluation
  - ontahi://plans/160-semantic-modules-composition-and-system-boundaries
  - ontahi://plans/163-operation-implementation-bindings-and-variants
---

System Model Lenses organize related Ontahí research without turning a presentation outline into a
new runtime taxonomy. They are questions asked of one system model, not four disjoint subsystems:

1. **Representation** asks which domain and computational meanings are explicit, addressable, and
   reflectable. Entities, Relations, Operations, Events, Selections, semantic Modules, languages,
   dialects, and possible canonical forms contribute evidence to this lens.
2. **Execution** asks how represented meaning is evaluated and which guarantees an evaluator must
   preserve. Immediate and durable runtimes, interpreters, generated implementations, Runtime
   Protocol, storage, transport, and placement are distinct mechanisms under this lens.
3. **Composition** asks how independently meaningful contributions become one executable system
   without erasing their ownership or semantics.
4. **Evolution** asks how definitions, implementations, bindings, policies, and runtime placement
   can change while their identities, contracts, compatibility, and evidence remain legible.

These lenses overlap. Runtime Protocol, for example, has a representational contract, enables
distributed execution, participates in composition, and requires versioned evolution. A feature
should not be assigned exclusively to one lens merely to simplify a diagram.

## Three composition questions

Composition currently exposes at least three independent questions:

1. **Computational composition**: how fine-grained Effects, Operations, Units of Work, durable waits,
   distributed evaluation, and longer-lived Interactions relate without assuming that every level
   is a strict container of the previous one.
2. **Structural composition**: how Entities, Relations, Operations, Events, and other contributions
   form semantic Modules and a larger Application graph; how subgraphs and clusters project or
   partition that graph; and how semantic ownership remains distinct from physical placement.
3. **Concern composition**: how a domain program is combined explicitly with infrastructure,
   authority, observability, Model Support, resource governance, and behavioral policy. Separation
   alone is insufficient: the composition rule, provenance, conflicts, optionality, and resulting
   guarantees must remain inspectable.

The three questions may share mechanisms but are not aliases. A Unit of Work does not define a
Module boundary; a Module does not imply a service; an adapter binding does not become domain
meaning simply because the composed Application needs it.

## Computational scale

Ontahí investigates continuity across different scales of computation rather than reducing every
long-lived behavior to a workflow:

```text
observable effect -> domain operation -> unit of work -> distributed evaluation
                                                     -> durable continuation

multiple computations + actors + channels + elapsed time -> interaction
```

The arrows are a reading aid, not a claim that these concepts form one strict ownership hierarchy.
Durable execution preserves and continues a computation across interruption. An Interaction
preserves the identity and meaning of actor-system participation that may span several completed
computations, pauses, channels, and participants. Existing Ontahí Operation Interaction and Atlas
Interaction work provide related but not yet unified evidence.

## Evolution of behavior

An Operation contract, one or more implementation bindings, runtime selection policy, rollout
policy, and observed evidence are different semantic subjects. Their separation can support
progressive implementation, behavioral variants, experiments, and replacement of provisional
human- or model-backed behavior with specialized implementations. It does not by itself prove
feature flags, automatic optimization, or safe live migration.

Any public form must preserve contract compatibility, authority, resource accounting, provenance,
variant identity, and reproducibility. Plans 163 and 125a own narrower evidence for implementation
bindings and resource governance; this lens only records the larger relationship.

## Status discipline

The lenses mix implemented mechanisms, bounded experiments, and research hypotheses. They must be
projected with explicit evidence rather than presented as one delivered architecture:

- **implemented** means executable behavior with repository evidence;
- **experimental** means a bounded proof exists but its general form remains unsettled;
- **research direction** means a useful question or target shape still needs a proof.
