# 181. Ontahí Primary Goals

Status: research

## Summary

Evaluate the [five candidate goals](../../docs/primary-goals.md) against the existing Ontahí
architecture. Use the results to refine the framework's rationale and supply a federated case
for Atlas Goal Model v0.

## Research / Evidence

Start with the [Vision](../../docs/vision.md), the Unit Of Work and Runtime Protocol items linked
from the working note, and the distributed placement investigation. Use
`atlas://plans/165-goal-model-validation-and-reasoning` for Atlas-owned questions about Goal
representation and navigation.

## Execution Slices

- [ ] Trace each candidate to an existing model, a concrete decision and a plausible
      counterexample. Record where the proposed goals overlap or leave a motivation unexplained.
- [ ] Work two cases in detail: changing an Operation's placement while preserving guarantees,
      and distinguishing delivery of runtime instrumentation from evidence of semantic observability.
- [ ] Compare Experimental Evolution as a peer goal with experimentation as part of
      Intentional Evolution. Keep both interpretations recorded until the cases justify a choice.
- [ ] Review implications for the Vision, Book of Style, Living Systems and the developer
      presentation. Preserve the working note as the source for shared wording.

## Verification

Each case identifies the intended contribution, the guarantee or claim, the evidence available
and the unresolved uncertainty. Atlas can reference the Ontahí-owned material by canonical
source URI.

## Non-Goals

Runtime changes, changes to the scheduling of topology work, reopening Variants or
Authorization design, and a reclassification of the architecture.
