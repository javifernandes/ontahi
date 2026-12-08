# @ontahi/runtime-vercel-workflows

Vercel Workflow integration for Ontahi durable tasks.

## Public Entry Points

1. `@ontahi/runtime-vercel-workflows/runtime`: creates an Ontahi `TaskRuntime` from host task storage and a workflow resolver.
2. `@ontahi/runtime-vercel-workflows/executor`: runs Ontahi tasks and steps inside a host-owned Vercel Workflow entrypoint.
3. `@ontahi/runtime-vercel-workflows/reconciliation`: maps and reconciles Vercel Workflow run state into Ontahi task snapshots.
4. `@ontahi/runtime-vercel-workflows/codegen`: emits statically discoverable workflow and step entrypoints from an analyzed Ontahi application.

The codegen entrypoint owns runtime-specific rendering but not generated files. Hosts provide output paths, their configured workflow runtime module, and optional task step runners. The runtime package does not own application task definitions, concrete task storage, routes, or step executors.

For a task that fits in one Vercel step, supply `taskRunnerImport` with the module path and
exported runner name. The generated workflow only dispatches the registered step. The runner,
including its task store and Node dependencies, loads inside that step. The host runner owns
validation and task lifecycle updates. Automatic retries of the whole task are disabled.
Use this path for bounded server work that does not need workflow-level sleeps or interactions.

## Workflow SDK version

Ontahi CI runs the generated workflow bundle with Workflow 4.8.19 and the corresponding Next.js
builder. Workflow 4.8.19 pins `devalue@5.9.2` through `@workflow/core`. Ontahi CI overrides that
transitive dependency to `5.9.3`. Hosts pinning Workflow 4.8.19 should apply the same override in
their own package manager configuration.

## Interaction resumption

Explicit Task executions can suspend on Ontahi choice, input, and approval Interactions. The executor
registers an adapter-private Vercel Workflow hook before it publishes the canonical `waiting` Task
checkpoint. `TaskRuntime.respondToInteraction` then authorizes and validates the response, atomically
claims that checkpoint in Task Storage, and resumes the same workflow run through the native hook.

This mapping keeps Ontahi Task Run ids distinct from Vercel workflow run ids, preserves approval
proposals in the canonical checkpoint, and ensures concurrent responses can resume only the atomic
claim winner. Hook tokens and Vercel payload mechanics are not part of the public Interaction model.
Hosts must provide Task Storage with `claimInteraction` support.
Graph-backed executions also provide `createExecutionContext`, allowing each workflow task or step
invocation to rehydrate the application resources used by the unchanged domain definition.

Legacy imperative `context.interact.*` calls remain explicitly unavailable in this runtime.

## Durable Event waits

Explicit executions may suspend on the same serializable Event waits supported by the native Task
Runtime. The executor requires a configured Event Runtime with retention, durable acceptance,
durable delivery, acknowledgement, and the durable claim API. It registers the canonical stable
waiter subscription, uses Vercel durable sleeps between claim attempts, and supplies the claimed
canonical occurrence to the unchanged execution step.

Task Storage remains the lifecycle authority: `claimEvent` atomically selects the one continuation
winner before the delivery is acknowledged. Occurrence, delivery, claim, ingress, and resume
evidence remain in the canonical checkpoint rather than becoming Vercel-specific state. Hosts must
provide `events` to the executor and Task Storage with `claimEvent` and `cancelEvent` support.

This mapping does not provide Event history, general replay, arbitrary predicates, or stronger
guarantees than the configured Event Runtime. Cancellation and timeout end the waiter subscription;
they do not erase the retained occurrence.

## Storage and recovery

Atomic admission requires `admit` on Task Storage. Ordered observation uses
`observeSnapshots`, and active-run cancellation uses `updateIfStatus`. PostgreSQL Task Storage
provides these capabilities with the current schema. Use `cancelEventWait(ref)` for a pending
Event subscription.

Local World covers adapter recovery and external-write reconciliation. A managed Vercel preview
also verifies submission recovery with PostgreSQL Task Storage. PostgreSQL Tasks with
`submissionRecovery: true` support recovery between Task admission and provider submission.
Unjournaled submissions retain that gap.

See the [Durable Operations guide](../../docs/developers/02-core-concepts/09-durable-operations.md)
for host wiring and the [conformance matrix](../../docs/durable-operation-conformance.md) for
the configurations exercised.

### Fence Workflow submission and linkage

For PostgreSQL Task Storage, set `submissionLeaseMs` on
`createVercelWorkflowTaskRuntime({ taskRunStore, resolveWorkflow, submissionLeaseMs })`.
The adapter claims and renews a lease while it calls the Workflow SDK. The provider reference
is attached once with a conditional Task write that checks ownership and expiry against the
database clock. An ambiguous provider response leaves the submission recoverable.

A host with a durable submission journal can call
`createVercelWorkflowSubmission(taskRunStore, submissionLeaseMs)` from the same runtime
entrypoint. Call `claim(ref)` for the already-admitted Task, renew the claim while doing
provider work, then call `attach(claim, workflowRunId)`. An undefined attachment means the
caller lost ownership or the reference was already attached. Reload the Task to obtain its
current reference. The host supplies a persisted provider identity and determines whether
to dispatch, requeue, or link based on its journal and the provider result.

### Recover journaled submissions

With PostgreSQL Task Storage, apply the current Task schema and enable
`submissionRecovery: true` on the same runtime. The lease defaults to 60 seconds.
The adapter records the Workflow SDK's generated run ID and encoded requests in the
Task row before it creates or enqueues the Workflow. A worker can discover and recover
unlinked runs without reading snapshots or repeating the original invocation.

```ts
const runtime = createVercelWorkflowTaskRuntime({
  taskRunStore,
  resolveWorkflow,
  submissionRecovery: true,
});

const { attached, failures } = await Effect.runPromise(
  runtime.runSubmissionsOnce!(['Todo.export']),
);
```

Call the poll from a recurring worker loop with the Task IDs owned by the host. Report the
per-Task failures to the host supervisor. The worker uses the persisted deployment and
Workflow IDs. It creates a missing Workflow, requeues a pending Workflow with the original
arguments, or links an already-started Workflow. The PostgreSQL attachment clears the
pending journal and lease atomically. Submissions admitted without journaling keep their
previous recovery behavior.
