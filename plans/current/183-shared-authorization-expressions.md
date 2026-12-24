# 183. Shared Authorization Expressions for Graph Reads and Atomic Mutations

Status: current

Canonical ID: `ontahi://plans/183-shared-authorization-expressions`

Shapes: [Authority and Policies](../../atlas/items/authority-and-policies.md),
[Selection](../../atlas/items/model/selection.md), and
[Unit of Work](../../atlas/items/model/unit-of-work.md).

Consumer proof: [Atlas Workspace Authorization Model Spike](atlas://plans/166-workspace-authorization-model-spike).

## Summary

Make a pure, receiver-owned graph expression reusable as the population scope of a Graph Read
and as an exact-target authorization guard on an atomic Operation's mutation. Prove the same
declaration and fixtures against in-memory and PostgreSQL Ontahi storage. Keep the policy's
domain vocabulary in the application and use Ontahi's Selection and transaction machinery
directly in the first implementation.

## Context and Evidence

The [Atlas spike](atlas://plans/166-workspace-authorization-model-spike) passed six shared
membership fixtures through Graph Read and a real Operation. Its installed Ontahi rejected a
relation image as receiver policy scope, so the spike obtains workspace IDs in a trusted pre-read.
For writes, it uses a separate guarded SQL adapter. In its PostgreSQL race, an earlier revocation
locks the membership, the pending UPDATE waits, and the committed revocation causes denial.

The current Graph Read dispatcher still validates receiver scopes as scalar membership, including
the nested scope seam covered by [Plan 161](../current/161-authority-scoped-nested-view-materialization.md).
The caller's relation-image capability is a distinct surface. Atomic Operations already establish
a transaction-scoped child Unit of Work. Existing transaction scope alone does not make
an unlocked check followed by a write safe against concurrent authority changes.

The [BookOps authorization plan](bookops://plans/78-first-class-authorization-and-relationship-policies)
provides the relationship-fact vocabulary and treats CASL as a possible adapter. This plan tests
whether Ontahi's own expression model is sufficient for this slice. The broader
[model-execution security plan](../backlog/153a-model-execution-security-and-authorization.md)
continues to own delegation and provider disclosure research.

## Proposed Form

The following example is conceptual; choose public API names after proving the internal boundary.

```ts
const activeMembership = (principal: Principal) =>
  Selection.where(Membership, m => m.userId.eq(principal.subject)).and(m => m.status.eq('active'));

const readableWorkspaces = (principal: Principal) =>
  activeMembership(principal).through('workspace');

const writableWorkspaces = (principal: Principal) =>
  activeMembership(principal)
    .and(m => m.role.eq('owner'))
    .through('workspace');
```

Both grants use one membership expression. The owner refinement applies to the same membership
row before traversing to its workspace. The read dispatcher intersects the receiver scope with
the caller Selection outside caller negation. The Operation resolves the canonical receiver and
intersects its exact mutation target with the guard. Missing or invalid authority yields an
empty scope or a typed denial, respectively.

```mermaid
flowchart LR
  A["Application declaration and trusted Principal"] --> E["Pure Selection over the registered graph"]
  E --> R["Graph Read scope intersected with caller Selection"]
  E --> O["Atomic Operation guard intersected with exact target"]
  R --> S["Storage evaluates policy with read, before pagination"]
  O --> U["Child Unit of Work binds transaction and writes conditionally"]
  U --> C["Commit releases mutation outcome and after-commit work"]
```

Authoring is trusted TypeScript. The evaluated artifact is constrained data, with explicit
trusted parameters and relation traversal over registered topology. Expression evaluation has
no ambient clock, randomness, callbacks, or external I/O. Provider reads are execution of the
expression. Cache compiled structure if needed, never reuse an allow decision across execution
boundaries as part of this slice.

## Scope and Non-Goals

- Support one bounded relation hop from filtered source records to the protected target, for
  receiver-owned Graph Read scope and one atomic single-receiver update. Preserve existing
  scalar scope and field projection behavior.
- Start with memory and PostgreSQL. Fail closed where the provider lacks the required read or
  transaction semantics. Additional providers, nested relational scopes, live authorization
  subscriptions, and broad command coverage are follow-up decisions.
- Keep the wire contract and caller field capabilities independent from receiver-owned scopes.
  Policy predicates and their dependency rows remain server-side.
- Leave Atlas's textual DSL, CASL or other engines, generic policy composition, provider
  disclosure, and time-based authority outside the first implementation.

## Execution Slices

1. **Expression contract.** Reuse or narrow the Selection IR. Validate target identity, source
   entity, relation hop, allowed predicates, and parameter provenance. Distinguish trusted
   policy compilation from caller-authored selection validation. Add negative tests for missing
   principal, wrong relation, wrong target, and unsupported shapes.
2. **Read lowering.** Admit the relation image as a receiver-owned root scope. Execute the
   intersection in the same read snapshot before projection, ordering, limits, and counts for
   supported read modes. Verify that caller negation or filters cannot remove the policy and
   that internal membership fields never enter the response or advertised capabilities.
3. **Mutation lowering.** Bind the guard and target in the atomic Operation's transaction child
   Unit of Work. Carry the intersection to the protected Command. Establish a write
   linearization point against revocation using a single conditional mutation and appropriate
   locking or an equivalent provider guarantee. On PostgreSQL, test row-lock behavior at
   Read Committed and document the supported predicate shape. In memory, evaluate against the
   transaction state that the write uses. Denial, rollback, and unsupported-provider failures
   must cause no target changes, mutation outcome, reactions, or event intents.
4. **Atlas adoption proof.** Install a candidate Ontahi build in an isolated Atlas checkout and
   replace the spike's pre-read and guarded SQL adapter with native execution. Keep its six
   fixtures in Atlas and run them unchanged in both backends, plus the revocation races. Map
   the member read and owner write first. Verify that the separate authenticated-public
   projection grant still does not confer Workspace membership or mutation authority.

## Acceptance and Verification

- [x] One declaration is reused in native Graph Read and in a native atomic mutation; the write
      adds a role refinement without duplicating active-status, actor, or target semantics.
- [x] A receiver scope constrains the same protected population in memory and PostgreSQL,
      including caller filters and negation. Reads never materialize authority in a separate
      pre-read for this scope.
- [x] All six Atlas fixtures pass unchanged in both backends. A viewer reads but cannot write,
      and an owner on another workspace cannot act on the requested receiver.
- [x] Deterministic PostgreSQL tests cover both lock orders: a committed revocation that wins
      the lock denies the write, and a successful write that wins the lock orders before
      revocation. Failed authorization and rollback publish no outcomes or after-commit work.
- [x] Unsupported policy or provider paths fail closed. Authorization data stays out of the
      portable caller Query and responses.
- [x] A candidate package passes the Atlas spike without its two workaround adapters. Record
      the package version, supported isolation, limitations, and framework and consumer test
      results.

## Decisions and Open Questions

Start with the existing Selection IR and direct adapters. Revisit a third-party adapter only
when a concrete use case needs a capability missing from the native slice. Treat policy approval
and domain availability as separate contracts, even when both reuse the same operators.

Decide where a guard attaches so that alternate ingress and nested Operations cannot bypass
the protected write. Determine whether the safe PostgreSQL lowering can be generalized beyond
the single membership row before adding multi-hop expressions or negative existence checks.
Record these decisions in the durable model once tested.

## Checkpoint

The new bound Command form `guardedBy(targetRef, scope)` binds the receiver explicitly. The
transaction runtime accepts a single belongs-to image of stored-field equalities and rejects
changes to the target identity. A miss fails the Command with `authorization_denied`; it cannot
fall back to an unconditional update. PostgreSQL uses `EXISTS … FOR SHARE` on the qualifying
source row inside the native UPDATE. In-memory storage evaluates the image against the child
transaction dataset. Protected writes use the existing Operation and transaction boundaries.

Graph Read validates root scopes against registered server definitions without registering private
dependencies as caller capabilities. The receiver-owned predicate works with a v1 caller Query;
the caller still needs v2 and its own grants to submit a relational Selection. Nested scopes and
observation retain their existing restrictions.

Packed Core, SQL, and PostgreSQL `1.0.0-alpha.35` candidates were installed in an isolated
consumer. The Atlas spike's native mode passed 19 tests against memory and PostgreSQL 18, including
the same six fixtures in each backend, a typed rollback after the UPDATE, and both lock orders at
Read Committed. The race fixtures keep the first locker pending until PostgreSQL reports a blocked
backend. Core coverage separately checks that a legacy provider cannot execute a guarded
Command and that caller negation cannot escape the receiver scope.

Core (2,014 passing, one skipped), SQL (41), PostgreSQL unit (10) and database integration (50),
and Atlas source/snapshot (25) suites passed. The three affected packages built, typechecked, and
passed lint. A full Atlas dependency upgrade is outside this consumer rehearsal.

The implementation stays on the plan branch until integrated. Atlas production remains pinned
to its existing Ontahi version.
