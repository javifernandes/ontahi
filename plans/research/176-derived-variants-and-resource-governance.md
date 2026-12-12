# 176. Derived Variants And Resource Governance

Status: research

Related plans:

- [175. Replicated Entity Reconciliation Operation](../current/175-replicated-entity-reconciliation-operation.md)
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
- **Beanie** provides the motivating dependency graph from prior product experience. An original
  edit could mark translations stale while localized audio stayed aligned with the last
  published text for its locale. A change to that published text then invalidated its own audio.
  Beanie used Amazon Polly for early TTS, experimental browser recording, and a studio workflow
  with coverage exports, file naming conventions, and audio upload mapped to lines. Confirm
  historical details against implementation or fixtures before treating them as compatibility
  requirements.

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

Model translation freshness against the original revision and audio freshness against the
published text revision for the same line and locale. An original edit invalidates source audio
and translations. Localized audio stays current for its published text until that text changes,
whether by retranslation or direct edit. Expose both freshness signals in coverage so readers can
distinguish an aligned recording from a translation that needs review.

Exercise generated audio as a Resource-backed Operation and supplied audio as a publication
for a specific line, locale, and text revision. Use a studio coverage export and filename
mapping as evidence for asset attachment and stale recording detection. Keep browser recording,
the export UI, and the production upload pipeline outside the prototype.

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
   using deterministic adapters. Verify freshness before and after translation publication and
   attach one supplied audio asset to a known text revision.
3. Run the same derivation with a platform binding and a scoped BYOK binding. Exercise quota
   denial, retry, and a stale result with fake metered adapters.
4. Record the smallest shared contracts, a read and configuration sketch, and any follow-up
   plans for a public API or tool UX.

## Acceptance Checklist

- [ ] A localized book read resolves a stable variant and reveals its freshness. One edited
      block invalidates only affected derived outputs.
- [ ] A Beanie original edit invalidates source audio and translated text. Localized audio stays
      current for the published localized text. Publishing changed text for one locale invalidates
      only that locale's audio.
- [ ] Generated and supplied audio record which published text revision they cover. A supplied
      recording mapped to an earlier revision cannot satisfy coverage for the current text.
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

## Prototype Checkpoint

The first proof uses the existing Materializer runner to track freshness by revision. One
BookOps block edit checks only its translation. In the Beanie fixture, an original edit
leaves localized studio audio aligned with the published text. Publishing a changed localized
line makes that audio stale while retaining its earlier text revision for coverage. A second
proof invokes a server Domain Operation with the original text and its revision. A controlled
translation finishes after an original edit, and the in-memory publication guard rejects it
even before a newer derivation has run. A retry publishes from the new text.

The PostgreSQL integration repeats that race against a disposable database. Publication locks
the source row and compares its revision before writing the translation in the same
transaction. The stale attempt preserves the last publication and a fresh retry records the
new source revision.

The Resource proof invokes one Operation under two trusted Workspace bindings with fake
platform and BYOK providers. A shared in-memory counter reserves one unit per admitted call.
With one unit left, the competing invocation returns a quota exhaustion outcome without a
provider call or publication. The admitted invocation can then publish, and the other
Workspace keeps its own budget.

The PostgreSQL quota proof starts two instances of the same Operation on separate database
connections. Both reach the same Workspace's last unit. A conditional update reserves it
for exactly one instance. The rejected instance skips the provider and preserves the
current publication while the admitted translation is in flight. The reservation persists
in the active Data Graph as a Core `ResourceQuota` Entity. The host provides the trusted
subject and active storage. The service attempt boundary performs the reservation using a
conditional Entity Mutation Command and retries a conflicting balance read. Missing balances
deny admission. Admitted calls reuse the existing service Resource attempt evidence. Quota
windows and settlement remain open.

Managed Data Graph transactions reject governed service attempts before quota reservation.
The provider can run before the publication transaction, so quota remains charged if
publication fails. This also avoids reserving through the root pool while a transaction holds
a connection.

## Atlas Item declaration proof

`defineDerivedEntityVariant(AtlasItem, { derive, input, storage })` declares the derivation
Operation and its input mapping. Reads return the last publication and its freshness.
Refresh captures the source revision before invoking the Operation. The host's publication
boundary compares that revision atomically before writing the candidate.

The Atlas fixture uses the declared AtlasItem and a Markdown translation Operation backed by
Ollama. It exercises the Ollama request adapter with deterministic responses in the test suite
and with a local model in a smoke run. An edit retains the old translation while an earlier
response is in flight. The late response is rejected, a fresh attempt publishes, and an
exhausted ResourceQuota keeps the last publication visible without another provider request.

The fixture stores the original and translation in memory. The existing PostgreSQL proof
covers the publication guard separately. A later adoption should connect the declaration
to the Atlas content and Entity persistence path before exposing it in the product.

## Atlas PostgreSQL checkpoint

Atlas connected the declaration to its active PostgreSQL storage. The application loads the
imported Markdown and the stored Item-and-locale variant together. Publication locks the source
record and its Item binding, compares the content hash, and upserts the translation using the
same database transaction. The consumer test recreates both the application and connection
pool and reads the original translation before editing again. It verifies that a newer
publication survives a late response from the preceding revision. ResourceQuota uses a server
Entity declaration so application composition and governance queries share the same identity.

## BookOps block translation checkpoint

The BookOps translator proof uses the published Ontahí alpha.32 API and the existing
`translateContent` function inside an Operation. One fixture book has two published Spanish
block translations. The variant key is book, block, and locale; the source revision is the
block's content hash. Editing one block schedules only that variant. While its provider
response is paused, reads return the previous publication with stale freshness and the
neighboring block stays current. After publication, only the edited block has a new content
hash and translation, and a further scan schedules no work.

The proof uses a controlled provider and in-memory storage. BookOps still needs a
revision-checked publication adapter for its existing Supabase translation rows before the
CLI or reader adopts the same lifecycle. The SQL comparison and upsert must commit together
to reject a response that finishes after another source edit.

## BookOps Supabase publication checkpoint

BookOps now exercises the guarded publication contract against local Supabase through its
existing translate runner and repository. A service-only RPC locks the original block and its
book ownership, compares the captured content hash, and upserts the existing translation row
in one transaction. Translation sync continues to import existing artifacts.

In the integration fixture, one book has two published Spanish blocks. Editing one block
schedules only that block. The previous publication stays readable while the response is
paused. A second edit publishes through a fresh attempt, and release of the older response
cannot replace that publication. The neighboring block retains its original translation row.
The normal BookOps translate runner now uses the published derived-variant API for its
freshness reads and refreshes. Its derivation Operation reuses BookOps field translation,
and its publication adapter delegates to the Supabase RPC. BookOps owns scope, locale,
progress reporting, and the reader's persisted translation shape.

Implementation and local Supabase race test: [BookOps #545](https://github.com/javifernandes/bookops/pull/545).

## Deferred research on architectural variation

**Objective.** Compare alternative implementations, engine, placement and resource bindings under
the same semantic contract. Use the
[Classroom portability experiment](142m-webassembly-portable-execution-targets.md) to vary one
dimension at a time. Study assignment at deployment or invocation, and what stays pinned for
nested calls, retries and durable resumption. Record implementation and placement in evidence
so product experiments and architecture experiments can be interpreted independently.

**Closure.** Compare at least two real alternatives, document assignment scope and stability, and
show that assignment selects only among eligible choices. Real implementations, observable
placement and evidence from retries are signals to revisit the design. See
[execution eligibility](158-semantic-execution-context-governance-and-evidence.md#deferred-research-on-execution-eligibility)
and [Operation Implementation Bindings](../current/163-operation-implementation-bindings-and-variants.md).
