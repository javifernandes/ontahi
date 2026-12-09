---
id: ontahi.model.operation-implementation-binding
kind: concept
title: Operation Implementation Binding
parent: ontahi.model.domain-operation
status: shaping
horizon: next
supports:
  - ontahi.model.domain-operation
  - ontahi.model.operation-invocation
  - ontahi.model.operation-execution-resilience
  - ontahi.model.model-backed-operation-execution
  - ontahi.model.semantic-module
  - ontahi.runtime-capability-model
typeOf:
  - spec-workstream-atlas.atlas-model.model-item
relatedPlans:
  - ontahi://plans/163-operation-implementation-bindings-and-variants
  - ontahi://plans/120-ontahi-environment-resources-and-semantic-bindings
  - ontahi://plans/154-semantic-program-kernel-and-distributed-evaluation
  - ontahi://plans/160-semantic-modules-composition-and-system-boundaries
---

An [[ontahi.model.operation-implementation-binding|Operation Implementation Binding]] relates one
stable [[ontahi.model.domain-operation|Domain Operation]] contract to an implementation available in
a concrete application environment.

The contract preserves semantic identity, input, output, failures, authority, and invocation. An
implementation may execute as local code, a model-backed computation, a durable definition, a
remote system, another Ontahí subgraph, or another language/runtime. Binding and selection are
runtime composition concerns rather than caller-authored Operation input.

One binding is the ordinary case. Several registered implementations become useful for technology
migration, feature flags, controlled rollout, A/B testing, fallback, shadow evaluation, or
environment-specific execution. Those policies remain distinct: selection occurs before an
attempt; fallback changes binding after failure; shadow execution must not duplicate effects.

The primary authoring form may colocate named implementations and a dispatch policy with the
Operation contract; this does not collapse their internal meanings. The simple `run` form remains
the ordinary single-implementation case. The first static selector names one implementation with
`dispatch.use`; caller input cannot select it.

An application environment may instead satisfy `operationBinding(key)` through its trusted
`operationBindings` composition map. Resolution occurs once while binding the application graph;
missing bindings and selections absent from the Operation's implementation registry reject
composition. Reflection explains the effective implementation and whether it came from a static
selector or an environment binding. This environment seam does not imply per-invocation routing,
rollout, fallback, or feature-flag semantics.

The selected binding is trusted execution context and attributable evidence. Every immediate
execution attempt records the stable implementation id and optional kind before its body runs.
Stable binding identity may be safe to retain while provider model, endpoint, process topology,
credentials, and other adapter details remain protected by disclosure policy.

This concept generalizes existing adapter boundaries without forcing every integration through
Events. A remote Operation binding preserves request/result semantics; Events continue to represent
facts, subscriptions, fan-out, and delivery.

## Context variants in DevTools

A host can expose a context variant catalog over Runtime Protocol for a model-backed operation.
The catalog names the operation, its options and the default. DevTools discovers it through
the current transport. The override applies in that client session, and the host still validates
the invocation and the requested variant.

In Todo, `TodoList.recommendNextAction` keeps one operation and varies what the model receives
about the same list: basic task data, dependencies, or dependencies and availability. Activity
shows which context ran. This catalog controls context assembly only. Operation implementation
bindings still control which implementation satisfies the contract.
