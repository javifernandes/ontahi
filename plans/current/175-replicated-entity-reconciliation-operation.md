# 175. Replicated Entity Reconciliation Operation

Status: current

## Summary

Give applications one server Operation to reconcile a scoped group of replicated Entities.
Reuse the observer acceptance runner and transactional Entity publication. Let the host bind
existing ingress, jobs, and domain Events to the Operation and supply the domain-specific
adapters, scope resolution, and derivation.

## Evidence

- [Plan 172](172-replicated-collection-observer-and-acceptance-runner.md) owns observer
  execution and accepted replica snapshots. [Plan 174](174-incremental-entity-publication.md)
  owns the Entity diff and guarded publication.
- Atlas adopted the declared GitHub source and active PostgreSQL storage in
  [Atlas PR #141](https://github.com/javifernandes/atlas/pull/141). Atlas still creates runners,
  collects accepted snapshots, compares derivation inputs, and coordinates publication.
- Atlas proved that a Plan rename can replace an Evidence Binding while the accepted GitHub
  Pull Request frontier and row stay unchanged. The Plan is a separate input derived from
  Markdown, which can come from the same GitHub repository. See
  `atlas://plans/156-adaptive-materialization-policy` and
  `atlas://plans/163-incremental-github-evidence-replication`.

## Proposed Form

Sketch the invocation around the two host intents. The TypeScript names are provisional.

```ts
// GitHub ingress resolves the repository and Workspace scope from the webhook.
await reconcile({ scope, observe: [PullRequest] });

// The Markdown ingestion path has already made the renamed Plan visible.
await reconcile({ scope, observe: [] });
```

Both invocations resolve the same publication group. In the first, Ontahí uses
`PullRequest.replicated.source` to resolve and run the observer with the active Entity storage.
In the second, it reads the accepted Pull Request snapshot from that storage and uses the
updated Plan input. Markdown observation can still read from GitHub. Both can then
compare the scoped input revisions declared by `EvidenceBinding.replicated.from`, call the host
derivation when those inputs changed, and publish through ordinary Entity Mutation Commands.
Require an accepted baseline for the second path. A missing baseline produces an explicit
outcome the host can use to request bootstrap.

Atlas supplies the trigger-to-scope mapping, collection identity and context, GitHub pagination
and frontier semantics, the current Atlas Plan and Item inputs, and Evidence Binding resolution.
Ontahí owns orchestration after invocation, including observing requested collections, loading
accepted snapshots, checking dependency revisions, and applying the ordered publication.
Keep Atlas-specific snapshot assembly and any outer publication transaction behind a narrow host
seam where needed. Start with the two Entity declarations and validate the seam in Atlas before
stabilizing it.

## Execution Slices

1. Characterize both Atlas paths and identify the existing revision claim, deletion coverage,
   projection snapshot, and post-commit event boundaries.
2. Compose the existing Core helpers in a server Operation with explicit scope and observation
   intent. Exercise both paths with an in-memory observer spy and the active storage capability.
3. Wire the Atlas webhook and committed Plan rename to the same Operation. Remove the replaced
   orchestration and preserve webhook activity and Atlas projection snapshot behavior.
4. Verify PostgreSQL failure and concurrency behavior and compare the resulting Entity rows and
   projection snapshot with a rebuild.

## Acceptance Checklist

- [x] A scoped GitHub webhook invokes the shared Operation, pulls the intended repository from
      its accepted frontier, and publishes the expected Pull Request and Evidence Binding changes.
- [x] A committed Plan rename invokes the same Operation, reads the accepted PR snapshot, and
      replaces the Evidence Binding when its target changes. Assert zero calls to the GitHub Pull
      Requests API, an unchanged accepted PR frontier and Pull Request row, and the expected
      post-commit relationship Events. Allow the Markdown ingestion path to read the updated
      Plan from GitHub.
- [ ] Duplicate delivery without effective changes emits no Entity mutation or extra publication.
- [ ] Failed or incomplete observation cannot authorize removals. A missing accepted baseline
      on the reuse path produces an explicit outcome without a Pull Requests API call or publication.
- [ ] Guarded publication rejects a stale computation, including a concurrent Plan revision
      change. Test dependency order and rollback of all Entity mutations and deferred Events.
- [ ] An accepted collection snapshot can survive a failed publication. A retry resumes from
      accepted inputs while the publication checkpoint stays at the last committed result.
- [ ] Atlas retains its domain hooks and removes the replaced runner and publication
      coordination. Verify parity of rows and projection content on both paths.
- [ ] Reuse the shared server telemetry adapter. Verify parentage and outcomes for observation
      versus snapshot reuse and for publication. Keep payloads and credentials out of attributes.

## Verification

Run focused Core orchestration tests and Atlas PostgreSQL integration tests. Count observer
and mutation calls explicitly. Inject a publication failure after acceptance and race scoped
invocations against the publication revision guard. Test the real webhook and Plan rename entry
points as well as the Operation in isolation.

## Decisions, Open Questions, And Closure

Keep the trigger mapping explicit. Reuse the active Entity storage and existing acceptance and
publication guards. Decide during the Atlas proof how to read consistent dependency revisions and
where the host's enclosing projection transaction fits. Keep scheduling, webhook deduplication
policy, automatic trigger registration, provider pagination, and delta snapshot storage outside
this slice. Close when the two Atlas entry points exercise the shared Operation and the
replaced application orchestration has been removed.

## Future Validation With Separate Authorities

Use the working [BookOps conversation experience](bookops://atlas/bookops/sharing-collaboration/conversations)
as the baseline. [BookOps Plan 113](bookops://plans/113-bookops-conversations-capability-extraction)
already owns extracting it into a reusable Ontahí domain capability. Carry the experience across
the extraction, including anchored discussion, replies, reactions, mentions, resolution, and the
rich composer. Keep host-specific anchors, permissions, reader placement, and notification delivery
configurable. Use the BookOps experience and its existing tests to evaluate what the package and
its reusable UI need to expose, including whether an Entity relation suffices or a trait adds value.

After Atlas adopts the capability, use an Atlas-owned Thread referencing a GitHub Pull Request
to validate separate authorities. A comment or resolution changes conversation state in Atlas
storage. A derived view can combine that state with the accepted PR snapshot without querying
the GitHub Pull Requests API. BookOps extraction and Atlas adoption remain follow-up work.

## Related Research

[Plan 176](../research/176-derived-variants-and-resource-governance.md) uses BookOps and Beanie to
test revision-based invalidation and publication for derived variants that consume governed
Resources. Its translation, quota, and BYOK cases can evolve independently of Atlas adoption.

## Implementation Checkpoint

Core runs scoped declared collection inputs through one server Operation. It distinguishes
observation, accepted snapshot reuse, and a missing baseline. The publication group orders
Entity removals and writes around the host transaction's prerequisite work. Atlas keeps
ownership of source-to-scope resolution, evidence derivation, revision claims, and its
projection snapshot. The Atlas PostgreSQL fixture bootstraps a baseline, dispatches a signed
merge webhook, and then dispatches a signed Markdown push. The push replaces the binding,
preserves the PR frontier and row version, emits both relationship Events, and makes zero
Pull Requests API calls. A duplicate delivery makes no additional calls or mutations.

Collection observation and reuse are traced through the server telemetry adapter. The host's
publication stages currently retain their existing telemetry and guards. Broader rebuild
parity, stale Plan revision races, and removal of the legacy complementary-webhook shortcut
remain follow-up work under this plan.

### Atlas rebuild parity checkpoint

The Atlas PostgreSQL fixture renames a Plan, then observes a new GitHub PR against stable
Plan identities. The incremental evidence materialization derives one PR and preserves the
original Pull Request row version. The reference rebuild starts in a separate empty schema
and observes the same final provider inputs. It produces the same persisted source records,
Items, Plans, structural bindings, Pull Requests, and Evidence Bindings, and the same full
published snapshot apart from its generation time.

### Stale Plan revision checkpoint

The Atlas PostgreSQL test starts two push Operations against the same persisted projection.
It pauses the candidate for the older Plan before publication, then commits the newer Plan
and releases the delayed candidate. The delayed candidate has a later observation timestamp,
so the persisted baseline revision is what prevents publication. Atlas rejects the delayed
attempt. The winning Evidence Binding and its PostgreSQL row version, the complete published
snapshot, the revision count, and the emitted lifecycle Events all remain intact.

### Complementary webhook convergence checkpoint

Atlas routes push and merge deliveries through the same reconciliation and publication path.
The GitHub adapter accepts a signed merge as a positive observation while the list endpoint
catches up. A provider observation at or after the merge can supersede it, including a removal.
The PostgreSQL fixture uses separate schemas for each delivery order while the GitHub list
omits the merged PR. Both orders produce the same Pull Request rows, Evidence Binding rows,
published snapshot content, and lifecycle Events. Repeating either delivery preserves
projection history and emits no additional Events.
