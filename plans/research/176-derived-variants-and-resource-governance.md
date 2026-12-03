# 176. Derived Variants And Resource Governance

Status: research

Related plans:

- [175. Replicated Entity Reconciliation Operation](../next/175-replicated-entity-reconciliation-operation.md)
- [164. Derived Models, Projections And Provenance](164-derived-models-projections-and-provenance.md)
- [165. Contextual Resource Bindings](../current/165-contextual-resource-bindings-and-reusable-configuration-modules.md)
- [125a. Model Execution Resource Governance](../current/125a-model-execution-resource-governance.md)

## Summary

Design how an application declares, reads, and refreshes persisted variants of a model when
producing them consumes governed Resources. Start with translation and speech synthesis.
Reuse revision tracking and materialization from the replicated models work and contextual
Resource resolution from Plan 165. Plan 175 remains focused on Atlas reconciliation.

## Consumer Evidence

- **BookOps** translates book content by block with Anthropic and Ollama adapters, persistence,
  and sync runners. Use this to test a book-level variant read backed by block-level
  invalidation. See [BookOps Plan 16](bookops://plans/16-extract-translate-package).
- **Beanie** provides the motivating dependency graph from prior product experience. A scene
  has lines with localized text and per-language audio. Editing the original can invalidate
  its audio and translated text. Replacing a translated line can invalidate that locale's
  audio. Confirm the historical behavior against implementation or fixtures before adopting
  it as a compatibility requirement.

## Proposed Form

The following is a design sketch. Select a variant by stable identity and derive it from
explicit inputs using an Operation.

```ts
Line.variants({
  key: 'locale',
  original: 'en',
  derive: translateLine,
});

const translateLine = translationOperation({
  uses: { translator: translationResource },
  prompt: ({ text, from, to }) => buildDialoguePrompt({ text, from, to }),
});

await Book.variant({ bookId, locale: 'en' });
```

The original has its own editable content and revision. A derived variant records the input
revisions and the strategy version that produced its current publication. Compare those with
current inputs to determine freshness. Keep serving the last published result while a new one
is queued, running, or blocked. An in-flight result based on superseded inputs cannot mark
the variant current. Test whether the read needs statuses for missing, stale, and current
content and how to surface a failure independently from freshness.

Model localized text and audio as separate outputs. Original text changes invalidate its own
audio and translations, and dependent audio becomes stale through the translation dependency.
When refreshing a translated audio asset, wait for a current translated text revision.
Decide how approved editorial overrides affect regeneration and downstream audio. Compare
this shape with an ordinary Operation before committing to a built-in translation Operation.
Document the shared translation semantics that justify a specialization, such as locale pairs,
glossary, formatting preservation, and output validation.

## Resources, Quotas, And BYOK

Declare a semantic Resource requirement on the derivation Operation. Resolve the configured
connection from trusted application context at execution time. The host owns configuration,
permissions, credentials, and entitlement rules. Exercise both a platform connection and a
customer-provided credential or connected account. Changes to connection configuration leave
variant identity intact. Decide separately whether a change alters the effective strategy.

Use the same admission and usage contract for model-backed derivations and paid service APIs.
Test a feature entitlement and a quota scoped to a book, author, or Workspace, with explicit
attribution to the Operation and connection. Define admission before the paid call, handling
of concurrent attempts and retries, and settlement when usage is actual, estimated, or
unavailable. Preserve the last publication on a quota denial or provider failure. Account for
calls that consumed resources even if their result lost the publication race.

Sketch the host UI for configuring approved connections, including BYOK. Define what
authorized Explorer, DevTools, and CLI views could show from the same runtime evidence.
Expose freshness, input revisions, attempt status, resource selection, usage, and policy
outcomes. Keep credentials and provider payloads out of reflected metadata and telemetry.

## Execution Slices

1. Map BookOps blocks and Beanie lines to stable variant identities, dependency versions, and
   publication boundaries. Compare against the existing Materializer and Resource contracts.
2. Prototype a BookOps-style book read and a Beanie-style text-to-translation-to-audio graph
   using deterministic adapters. Verify exactly which outputs become stale on each edit.
3. Run the same derivation with a platform binding and a scoped BYOK binding. Exercise quota
   denial, retry, and a stale result with fake metered adapters.
4. Record the smallest shared contracts, a read and configuration sketch, and any follow-up
   plans for a public API or tool UX.

## Acceptance Checklist

- [ ] A localized book read resolves a stable variant and reveals its freshness. One edited
      block invalidates only affected derived outputs.
- [ ] A Beanie original edit invalidates source audio and translations with their downstream
      audio. A translated text edit affects only the corresponding audio.
- [ ] Late, failed, and quota-blocked attempts preserve the previous publication. Verify usage
      attribution for a paid attempt that cannot publish.
- [ ] Trusted context selects platform or BYOK configuration without exposing secrets.
      Concurrent requests and retries exercise admission and settlement semantics.
- [ ] The design identifies which contracts are shared with Plan 175 and which belong to
      contextual Resource binding and governance. Record whether a dedicated translation
      declaration improves on the existing Operation form.

## Closure

Close with two executable design proofs and a recommendation on variant identity, invalidation,
and Resource boundaries. Defer product migration, billing integration, a general secrets
manager, and full configuration or inspection UI to their owning plans.
