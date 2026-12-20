# @ontahi/supabase

Supabase adapters for Ontahi applications.

See the canonical [Relations](../../docs/developers/02-core-concepts/03-relations.md) and
[storage adapters](../../docs/developers/03-runtimes/02-storage-adapters.md) chapters for the
application-level model and transaction boundary. This README documents provider-specific behavior.

This package depends on `@ontahi/core` and should not leak back into core. It currently contains:

1. `@ontahi/supabase/data-graph`: Supabase execution runtime and query/command helpers for the Ontahi data graph.
2. `@ontahi/supabase/tasks`: Supabase-backed task run store for Ontahi task runtimes.

Product-specific graph schemas, repositories, task definitions, and workflow descriptors stay in
the host application.

## Conventional Data Graph storage

`createSupabaseDataGraphStorage` assembles the query/command runtime, reflected Entity readers and
conventional mappings around one host-created client:

```ts
import { ontahi } from '@ontahi/core/runtime/server';
import { createSupabaseDataGraphStorage } from '@ontahi/supabase/data-graph';

const storage = createSupabaseDataGraphStorage({ client: supabase });

export const app = ontahi({
  entities: [Experiment, Participation, AnalysisRun],
  storage,
  operations,
});
```

The application bind supplies the complete Entity registry and applies conventional mappings once.
Pass `naming` or `overrides` when physical names differ, and `createError` when the host uses a
custom error type. Graph reads, commands and reflected Console reads reuse the same client.

The factory never reads environment variables or creates a Supabase client. The host still owns
credentials, service-role versus user-session choice, RLS configuration and client lifetime. Use
the lower-level `createSupabaseDataGraphRuntime` when read and command clients require different
acquisition or authority-dependent behavior.

The package does not currently provide an Event Runtime. Supabase Task Storage can persist and
atomically claim an Event-wait checkpoint, but occurrence retention and delivery must come from a
separately configured durable Event Runtime. A future `@ontahi/supabase/events` implementation must
define its own PostgREST/RPC, grant, RLS, lease, and stale-claim contract; direct PostgreSQL session
assumptions are not inherited through the Supabase client.

## Entity-backed Durable Operations with a server connection

A Supabase application can use `createPostgresEntityTasks` from `@ontahi/postgres/tasks`
in its server runtime. Use a PostgreSQL connection pool to the same database and give the
server role a private runtime schema. The pool must open every connection with that schema
first in its search path. This binding initializes its execution and Event tables in that schema,
so the role needs the privileges to create and maintain those tables.

```ts
import { createPostgresEntityTasks } from '@ontahi/postgres/tasks';
import { ontahi } from '@ontahi/core/runtime/server';

const binding = await createPostgresEntityTasks({ pool, retainedEvents: true });
const app = ontahi({
  storage: binding.storage,
  entities: [binding.entity, ...workerEntities],
  tasks: binding.tasks,
  events: eventDeclarations,
  eventRuntime: binding.eventRuntime,
});
```

Keep the pool in the server host. Client-facing PostgREST requests use their existing
roles and RLS policies. Keep the runtime schema outside PostgREST's exposed schemas.
When publishing an Event atomically with a business write, that write also needs to
run through the transaction-capable server binding. The server role needs the corresponding
privileges and the business tables must resolve on that connection.

The [integration proof](../postgres/src/tasks/entity-storage.postgrest.integration.test.ts)
runs real PostgreSQL and PostgREST side by side using separate roles. It forces an error
after acknowledging the retained delivery and verifies that the acknowledgement and
checkpoint roll back together. A retry resumes the same execution and acknowledges the
original delivery once. Public PostgREST reads still honor RLS and the API role cannot
access the runtime schema. This is a fresh-store composition. The rollout from the
existing PostgREST Task Storage remains work for the adapter adoption plan.

The [PostgREST-only settlement proof](src/tasks/task-run-store.postgrest.integration.test.ts)
tests a separate route for hosts without a PostgreSQL connection. The worker acquires
and renews an execution lease, then claims a retained delivery through PostgREST. A
settlement RPC advances the checkpoint and acknowledges the delivery in one request.
The test verifies fencing after lease expiry, rollback after a forced acknowledgement
failure, a single winner under concurrent retries, and RLS. It checks the stored resume
payload against Core's existing Event resume contract. It also verifies rollback of an
application write, occurrence and delivery in a single publication RPC. An independent
observer reads committed transitions in cursor order and detects a gap in retained history.
The RPC fixture also exercises the experimental `CheckpointPersistence` contract exported by
`@ontahi/sql/tasks`. The PostgreSQL binding exposes it as `binding.checkpointPersistence`;
the PostgREST fixture implements the same methods over HTTP. Both run the shared conformance
scenario for lease renewal, fenced takeover, checkpoint recovery, and atomic Event settlement.

### Install the PostgREST checkpoint worker

Resolve the [packaged SQL migration](migrations/001-checkpoint-worker.sql) from your application:

```sh
node -p 'require.resolve("@ontahi/supabase/migrations/001-checkpoint-worker.sql")'
node -p 'require.resolve("@ontahi/supabase/migrations/002-checkpoint-waits.sql")'
```

Copy both files into your project's SQL migrations and apply them in order with the same
PostgreSQL migration role. The first migration needs permission to create roles, schemas,
and functions in `public`. It creates the private
`ontahi_checkpoint` schema and two NOLOGIN roles. Keep the private schema out of the
PostgREST exposed schemas. With the migration administrator, grant both roles to your
PostgREST authenticator (substitute its actual database role name if it differs):

```sql
grant ontahi_checkpoint_worker, ontahi_checkpoint_producer to authenticator;
```

Give each server-side client a JWT accepted by your PostgREST deployment with the matching
`role` claim. Keep these credentials on the server. The worker role can list, claim, load,
renew, and write runs. The producer role can enqueue, publish Events, inspect outcomes,
and submit Interaction responses.
Both roles have application-wide scope. Grant neither role to browser-facing identities.
Applications that share a database across tenants need their own authorization boundary.

Run the worker with the worker-role client and a distinct ID for each live instance:

```ts
import { createSupabaseCheckpointWorker } from '@ontahi/supabase/tasks';
import { Effect } from 'effect';

const worker = createSupabaseCheckpointWorker({
  client: workerClient,
  workerId,
  tasks: [PrepareReport],
  renewalIntervalMs: 1_000,
});

await Effect.runPromise(worker.runWorker({ pollIntervalMs: 1_000 }), { signal });
```

Renew more frequently than the migration's 30-second lease. With the producer-role client,
call `ontahi_enqueue_checkpoint` with `task_id`, `run_id`, `checkpoint`, and optional
`input`. Use the registered Task ID and the Task's valid initial checkpoint. Publish
retained Events through `ontahi_publish_checkpoint_event({ event })`. Use
`ontahi_inspect_checkpoint({ task_id, run_id })` to read the outcome and settled Event IDs.

A Task can park on a Timer or Interaction. Workers pick up due Timers using the database
clock. The claim saves the continuation and acquires its lease in the same transaction.
Use the inspect RPC to read `dueAtMs` or the pending `interaction`. After the host has
authorized the caller, submit `ontahi_respond_checkpoint_interaction({ task_id, run_id, response })`
with the Interaction's ID and a choice, typed value, or approval decision. The first valid
response returns the execution ref and makes its saved continuation runnable. A stale or
already answered ID returns `null`.

New Event wait registration requires the host's Event declarations and durable Event runtime.
Event timeouts, retention, and atomic publication alongside business writes remain follow-ups.

The default RPC names and response contract are:

| RPC                           | Accepted input and response                                                                                                                                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ontahi_list_checkpoint_runs` | `task_ids` and `page_size`. Return eligible Task refs as `{ taskId, runId }[]`.                                                                                                                                                                   |
| `ontahi_claim_checkpoint`     | `execution_id` and `worker_id`. Return `null` for no work, `{ lease: null }` for a settled wait with no continuation, or `{ lease: { id, epoch } }`. Settle a matching retained Event in the same transaction as acquiring and advancing its run. |
| `ontahi_load_checkpoint`      | The execution and worker identity, plus `expected_epoch`. Return the current `TaskRunSource` under that fence or `null` if ownership was lost.                                                                                                    |
| `ontahi_renew_checkpoint`     | The same fence. Return `{ epoch }` for successful renewal, or `null` if ownership was lost.                                                                                                                                                       |
| `ontahi_write_checkpoint`     | The same fence and `changes`. Return the committed `TaskRunSource` or `null` if ownership was lost. Omit `checkpoint` to preserve it, and use `null` to clear it.                                                                                 |

`execution_id` is the JSON encoding of `[taskId, runId]`. Hosts can override the names
with `rpcNames`. The [clean database integration test](src/tasks/checkpoint-worker.migration.integration.test.ts)
exercises admission, competing workers, Timers, Interactions, Event recovery, and explicit
legacy migration through PostgREST with separate credentials. The legacy `createSupabaseTaskStorage`
continues to use its own Task Storage RPC.

### Pilot migration from legacy TaskStorage

On a host with the legacy `public.task_runs` schema below, apply
[003-legacy-checkpoint-pilot.sql](migrations/003-legacy-checkpoint-pilot.sql) after the first
two migrations. Use the same migration owner, with permission to alter the legacy table
and read and update its rows under the host's RLS configuration. Grant
`ontahi_checkpoint_migrator` to the PostgREST authenticator and issue that role's JWT
only to the operator running the pilot.

Call `ontahi_migrate_legacy_checkpoint({ task_id, run_id })` over PostgREST. The RPC
locks the legacy row, copies the suspended checkpoint with the same ref, and retires
the legacy row in one transaction. Retired rows reserve the ID and appear as cancelled
to the legacy adapter. Their checkpoint is cleared and late updates are rejected. Route
observation and responses for the migrated ref to the checkpoint RPCs. Retrying the
migration returns the same ref. A conflicting target row leaves the legacy run in place.

Migration 003 accepts explicit checkpoints parked on an Interaction. To also transfer a
retained Event, apply [004-legacy-event-checkpoint-pilot.sql](migrations/004-legacy-event-checkpoint-pilot.sql)
with the same owner on a host that uses the default PostgreSQL Event tables in `public`
(`ontahi_event_occurrences`, `ontahi_event_subscriptions`, and `ontahi_event_deliveries`).
The owner needs access to lock the legacy subscription and read and retire its delivery.
Supabase TaskStorage stores the checkpoint. The legacy host supplies the Event store.

Call the same migration RPC with the run's ref. The Event pilot requires one ready,
never-claimed delivery and an active matching subscription. It carries the original
occurrence and delivery IDs into a record scoped to this run and wait, then deactivates
the subscription and retires the old delivery as failed with reason
`ontahi-checkpoint-transfer`. The new worker records consumption when it acquires the
execution lease. A matching wait on another run does not receive the transferred delivery.
The migration shares the default PostgreSQL Event runtime's writer lock. Legacy publishers
and subscription writers that bypass that lock must be paused for the cutover.

To transfer a Timer, apply
[005-legacy-timer-checkpoint-pilot.sql](migrations/005-legacy-timer-checkpoint-pilot.sql)
after 003 and after 004 if the Event pilot is enabled. Call the same migration RPC.
It preserves the ref, checkpoint state, and original `dueAtMs`. The old worker loses
access to the continuation as soon as the transfer commits. The new worker can discover
or claim it only once the database clock reaches that instant. Runs that already
consumed their Timer are outside the pilot.

Legacy execution leases, acknowledged or in-flight Event deliveries, Event timeouts,
active executions, custom legacy tables, and application-specific admission keys are
outside this pilot.

## Task run storage

`createSupabaseTaskStorage` persists explicit execution state in nullable `checkpoint jsonb` and
semantic mutation metadata in nullable `execution_metadata jsonb` columns on `task_runs`. The
checkpoint is private runtime data; public snapshots expose only its pending interaction. Mutation
metadata remains server-side until a Runtime Protocol host explicitly projects it for the caller's
authority. The host owns the table migration; the minimum columns used by the adapter are:

```sql
create table public.task_runs (
  task_id text not null,
  run_id text not null,
  status text not null,
  input jsonb,
  trigger jsonb not null,
  subject jsonb,
  runtime jsonb,
  progress jsonb,
  checkpoint jsonb,
  result jsonb,
  execution_metadata jsonb,
  error jsonb,
  created_at timestamptz not null,
  started_at timestamptz,
  updated_at timestamptz not null,
  completed_at timestamptz,
  primary key (task_id, run_id)
);
```

The adapter also exposes bounded exact-subject discovery with optional lifecycle-status filtering;
authorization and projection remain application-owned.

Keeping the checkpoint in the same row as task status lets a new application process reconstruct a
named-step execution after the browser or server disconnects. Task definitions remain application
code and are registered again at startup; functions and runtime contexts are never serialized.

Install the SQL exported as `supabaseTaskClaimRpcSql` after the table migration. The RPC performs
Interaction claims, Event-wait claims, and Event-wait cancellation as one conditional
`UPDATE ... RETURNING`, so independent application processes cannot both resume one continuation.
It is `security invoker`: table grants and RLS remain authoritative. Grant `select`, `insert`, and
`update` on `public.task_runs` plus `execute` on
`public.ontahi_claim_task_run(jsonb)` only to the roles that operate Tasks. Supabase grants function
execution to `public` by default, so security-conscious hosts should revoke that default before
granting their application roles explicitly.

The exported function targets `public.task_runs`. A custom `tableName` therefore also requires a
compatible host-owned RPC and its name passed as `claimRpcName`; Ontahi does not interpolate table
names into RPC commands. The adapter has no native realtime observation, retention, or cleanup
policy. Runtime observation uses Core's polling compatibility path, and the host remains responsible
for archival and deletion. Task writes are not atomic with separate Data Graph or Event requests.

After applying host migrations, run the read-only column check with the same Supabase client
and table name used by Task Storage. It selects the adapter's columns with a zero-row limit
and throws with the PostgREST error if the projection fails.

```ts
import { verifySupabaseTaskRunSchema } from '@ontahi/supabase/tasks';

await verifySupabaseTaskRunSchema({ client });
```

The default table is `task_runs`. Pass `tableName` for a custom table. The check covers columns
read or written by the adapter, including `checkpoint` and `execution_metadata`.

Provider-backed tests run Core's complete Task Storage conformance proof through the real Supabase
PostgREST client, PostgreSQL 17, and PostgREST 13. They race independent clients and verify that RLS
also applies inside the claim RPC. They do not connect to a hosted Supabase project.

## Contextual Selection reads

`createSupabaseDataGraphRuntime({ entities: [...] })` supports contextual membership such as
`Book.by({ slug: 'book-one' }).parts.chapters.toQuery()`. Supply the complete receiver-owned
Entity registry, including source, intermediate and target definitions. The existing read methods
(`run`, `get`, `count`, buffered `stream`) retain their ordinary API and authority options.

The adapter lowers each hop to a native PostgREST empty embed and existence filter. It does not
prefetch source IDs or require a generic SQL RPC. Source predicates remain inside each membership
boundary; Boolean composition, target projections, ordering and limits preserve final target
membership. Count and exact-one reads use exact server count metadata. PostgREST executes with
the client supplied by the host, so RLS applies to source, intermediate, target and edge rows.

Physical FKs must match the declared relation join fields. Supported paths include `hasMany`
(including a self-FK such as `ContentNode.parent_id`), non-self `belongsTo`, and mapped many-to-many
relationships recognized by PostgREST. Many-to-many edges require single-field endpoint identities
and a physical composite key containing the endpoint FKs. Conventional table/column names and
explicit Entity mappings both work; this slice accepts simple SQL identifiers only. Missing or
ambiguous physical relationships fail at PostgREST, without a fallback to broader membership.

Inverse self `belongsTo`, composite many-to-many identities, virtual filter fields, contextual
Commands and observation remain unsupported. Custom computed-relationship overrides and schema
installation are not part of this API. The host owns schema compatibility and migrations.

For remote execution, a host may explicitly set `relationSelections: true` on its
`createGraphReadDispatcher`, backed by this runtime and its complete Entity registry. Policies
must grant each outgoing `selectionRelations` hop and scope each participating Entity. RLS is
additional protection, not a replacement for protocol authorization. Protocol v1 remains closed;
the low-level Supabase adapter does not automatically configure an application dispatcher.

Custom `SupabaseLikeClient` implementations must honor `.or(filter, { referencedTable })` for
nested alias paths as well as ordinary `.select(...)` embeddings. Ignoring the scoped-filter
option violates the contextual read contract. Exact-one/count clients must preserve count metadata.

Integration tests exercise PostgreSQL 17, PostgREST 13.0.0 and the actual Supabase PostgREST client
2.98.0 in disposable containers. They do not connect to a hosted Supabase project.

## Exact-one reads

Exact-one reads request `{ count: 'exact' }` with at most two root rows in the same PostgREST request,
before loading includes. The count measures filtered, RLS-visible membership before caller/server
row limits; a single returned row is not proof of uniqueness. Custom `SupabaseLikeClient`
implementations must preserve the exact count metadata. Missing metadata fails closed instead of
accepting a potentially capped result. Counting can cost more than a bounded row probe for large
Selections, but avoids a separate count/read race and handles server row caps correctly.

Reads and counts reject zero/multiple members and reject `one` combined with `limit(0)`.
Ordinary many-result and nullable first-result reads do not request additional count metadata.

## Exact Entity mutations

`createSupabaseDataGraphRuntime({ entities: [...] })` advertises Ontahi's focused
`EntityMutationCommand` capability for create, exact Ref-targeted update, and exact Ref-targeted
delete. The runtime resolves the semantic Entity from that registry, lowers declared column and Ref
mappings through PostgREST, requires exactly one returned row, and produces the same portable
created/updated/deleted delta as the in-memory, PostgreSQL, and remote runtimes.

Each command is one PostgREST mutation and remains subject to the project's grants and RLS. This
capability does not advertise bulk or Selection-targeted mutations, and it does not imply that
several commands can share rollback; use a server-side Operation or RPC when coordination across
multiple writes is required.

## Atomic many-to-many relationships

Selection-valued many-to-many Relationship Commands use one PostgreSQL transaction through the
standard `ontahi_apply_many_to_many_relationship` Supabase RPC. Install the SQL exported as
`supabaseManyToManyRpcSql` in a project migration, then pass the participating semantic Entities to
`createSupabaseDataGraphRuntime({ entities: [...] })`. The runtime owns selection lowering, exact
delta materialization, and explicit-Ref cardinality checks; applications do not implement relation
mutation behavior.

The RPC uses invoker rights. Existing table grants and row-level-security policies therefore remain
authoritative. If the client does not expose `rpc`, the runtime fails explicitly instead of silently
degrading an atomic Relationship Command into several PostgREST mutations.

Portable participant eligibility is included in a version 2 payload. The RPC locks the complete
source and target sets, checks every selected row, and rejects a mixed set without inserting partial
edges. `unlink` omits link eligibility and remains available for repair. Upgrade the installed SQL
when adopting this package version: an older version 1 RPC rejects constrained payloads instead of
silently ignoring their constraints.

## Atomic direct relationships

Direct `belongsTo/hasMany` Relationship Commands use the companion
`ontahi_apply_relationship` RPC. Install the SQL exported as `supabaseRelationshipRpcSql` and pass
the participating server Entities to `createSupabaseDataGraphRuntime({ entities: [...] })`.

```ts
student.course.assign(nextCourse, { ifCurrent: previousCourse });
```

The RPC resolves both endpoint Refs, locks the source and target rows, checks expected-current
identity and every portable source/target participant constraint, applies the FK transition, and
reports the previous value in one database transaction. A stale conditional assignment fails
without changing the edge; inverse `remove` preserves its expected target as a no-op guard. A
constraint rejection preserves the declared version, code, safe message, and parameters as
structured adapter evidence. The function uses invoker rights, so normal grants and RLS remain
authoritative.

Use `relationshipRpcName` or `manyToManyRpcName` only when a project installs the corresponding
function under a non-default name. If `rpc` is unavailable, neither path degrades to a racy
PostgREST read followed by update.

Each RPC is atomic for its one Relationship Command. The Supabase/PostgREST runtime does not
advertise Ontahi's compositional transaction capability: several client requests cannot honestly
share rollback merely because they are sequenced in one Effect. Required multi-mutation
coordination needs a server-side Operation or RPC that owns its database transaction.

Supabase-backed Operations still participate in Ontahi's ordinary UnitOfWork resource scope. That
scope can later coordinate Ref resolution and invalidation, but it does not manufacture a database
session. Calling the contextual `app.graph.transaction(effect)` facade with a Supabase/PostgREST
runtime fails before evaluating `effect`; it never degrades into sequential client requests.
