# Operation Contracts and Failures

An \concept{Operation Contract} says which values may enter, which values may leave, and which
failures or requirements are part of the operation's public meaning. Put every condition knowable from those
values in that schema. Reserve executable preconditions for facts that must be resolved when the
operation runs.

## Make static rules visible

`Archive` is a reserved TodoList name. That is a property of the Entity field, not a dynamic
precondition:

```ts
export const TodoList = entity({
  name: 'TodoList',
  fields: {
    id: f.id(),
    name: f.nonEmptyString({
      trim: true,
      exclude: {
        values: ['archive'],
        caseInsensitive: true,
      },
      messages: {
        exclude: 'Archive is reserved for system use.',
      },
    }),
  },
  operations: ({ self, commands, operation }) => ({
    createList: operation({
      input: O.pick(self, ['id', 'name']).named('CreateTodoListInput'),
      output: self,
      run: input => commands.insertReturning(input, ['id', 'name']),
    }),
  }),
});
```

`exclude` is reflected schema data. The server validates it, codegen preserves it, and a UI can
inspect the same values and message before invoking the operation. Nothing needs to execute to
discover that `Archive` is outside the accepted set. `createList` derives its input with
`O.pick(...)`, so it inherits the constraint from `self.fields.name`.

## Validate an operation input

The operation owns the parser for its complete input:

```ts
const validation = TodoList.domain.createList.input.safeParse({
  id: 'list-research',
  name: 'Archive',
});

if (!validation.success) {
  console.error(validation.issues[0]?.message);
}
```

`safeParse` accepts the same public values as the operation. It validates fields and normalizes
Refs or identity values into the semantic input the runtime understands. This is the low-level API
for code that needs to inspect a draft without executing it.

## Own the draft and execution together in React

When a component is editing the input it will later invoke, `useOperation` keeps those two parts as
one unit:

```tsx
const {
  input,
  execute: createList,
  isExecuting,
} = useOperation(TodoList.domain.createList, {
  id: crypto.randomUUID(),
  name: '',
});

return (
  <form
    onSubmit={event => {
      event.preventDefault();
      createList();
    }}
  >
    <input
      value={input.draft.name}
      onChange={event => input.setField('name', event.target.value)}
    />

    <button disabled={!input.isValid || isExecuting} type='submit'>
      Create
    </button>

    {input.issue('name') && <p>{input.issue('name')?.message}</p>}
  </form>
);
```

`input.draft` is the editable public value. `input.value` is its parsed, normalized value when
`input.isValid` is true. Calling `createList()` executes that value, so the component cannot validate
one object and accidentally send another. The server still validates the input authoritatively.

This is a headless operation-input model, not a visual form framework. The component decides how to
render fields and errors; the operation supplies their meaning. Another UI can consume the same
contract without duplicating `archive` as UI knowledge.

## Declare portable input conditions

A named `contracts.pre` condition is source authoring for portable Model Expression metadata. The
first supported Operation slice compares input Ref identity:

```ts
transfer: operation.atomic({
  input: graphSchema.object({
    student: graphSchema.existingRef(Student),
    previousCourse: graphSchema.existingRef(Course),
    nextCourse: graphSchema.existingRef(Course),
  }),

  contracts: {
    pre: {
      differentCourses: ({ previousCourse, nextCourse }) =>
        !previousCourse.is(nextCourse),
    },
  },

  *run({ student, previousCourse, nextCourse }) {
    // authoritative stateful work
  },
}),
```

Codegen analyzes the expression-bodied callback without invoking it and emits versioned JSON-safe
portable expression metadata. The server application and generated clients import the same
condition registry. The authoring callback is never a runtime fallback: missing or stale generated
metadata fails during application composition. Unsupported syntax fails codegen at its source line
rather than becoming opaque JavaScript.

Every condition has a stable id such as `Student.transfer.pre.differentCourses`, declared input
dependencies, and the conventional `operation_condition_rejected` failure. A client with the
dependencies can evaluate it before invocation:

```ts
const condition = Student.domain.transfer.conditions?.pre[0];

if (condition) {
  const result = evaluatePortableOperationCondition(condition, {
    previousCourse,
    nextCourse,
  });

  // satisfied | rejected | unknown
}
```

This is advisory UX. The authority evaluates the same portable expression again immediately before
the body. A client result never reserves state or substitutes for authoritative execution.
`unknown` means a dependency is unavailable; it is not rejection or permission denial.

Runtime-only applications can author the same portable expression explicitly with
`modelExpression.condition(modelExpression.define(...))`. That is a parity escape hatch for
environments without source analysis, not a second semantic model.

## Keep opaque dynamic checks explicit

Queries, Capabilities, time, and arbitrary Effect programs are not portable conditions. Put these
checks in the explicit `contract(...)` concern. Uniqueness, for example, depends on current
application state. A `createList` Operation may query for an existing TodoList before running its
Command:

```ts
operations: ({ self, commands, operation, app }) => ({
  createList: operation({
    input: O.pick(self, ['id', 'name']).named('CreateTodoListInput'),
    output: self,
    concerns: [
      app.validation.contract({
        pre: ({ name }) =>
          commands
            .where(list => list.name.eq(name))
            .exists()
            .thenIf(
              app.operation.fail(
                'todo_list_name_taken',
                'A TodoList already uses that name.',
              ),
            ),
      }),
    ],
    run: input => commands.insertReturning(input, ['id', 'name']),
  }),
}),
```

This precondition cannot be decided from the input alone. It resolves graph state immediately
before the operation body. `exists()` is a lazy boolean computation; `thenIf(...)` chooses the
computation to continue with. Here the true branch fails and the omitted false branch does nothing.
No row needs to be materialized.

Executable checks are necessarily less transparent than schema constraints and Model Expressions.
The callback cannot be serialized or reflected with trustworthy dependencies. Reflection may at
most report it as an opaque server-only concern; a client cannot predict it without executing the
required reads under authority.

> [!MARGIN] **The shortcut is not the contract.** `thenIf(...)` is fluent composition for the
> common boolean case. An opaque `pre` check may still return synchronously, return a Promise, or
> return an Effect. That freedom is useful, but it is also why `contract(...)` is explicitly
> server-only and opaque to reflection. The runner recognizes this concern as the opaque contract
> phase so atomic Operations keep its pre/body/post work inside one rollback boundary. Top-level
> `contracts.pre` now accepts named portable declarations only.

## Check the result with a postcondition

Portable postconditions are not part of the first Model Expression bridge. An opaque postcondition
receives both the accepted input and the result:

```ts
concerns: [
  app.validation.contract({
    post: ({ id }, created) =>
      created.id === id
        ? undefined
        : app.operation.createFailure(
            'unexpected_created_identity',
            'The created TodoList has a different identity.',
          ),
  }),
],
```

Returning a failure changes the operation result. It does not undo effects the body already
performed, so a current callback postcondition is an assertion—not a transaction or rollback
policy. A future stateful postcondition that promises rollback needs an explicit atomic Operation
boundary; the existing spelling alone does not supply one.

## Gate execution with requirements

`requires` is for a reusable runtime gate rather than a fact asserted by this operation:

```ts
createList: operation({
  requires: [todoListWritesEnabled],
  input: O.pick(self, ['id', 'name']).named('CreateTodoListInput'),
  // ...
}),
```

A requirement may inspect the normalized input and runtime context to answer questions such as
whether a feature is enabled or an actor may attempt the operation. Requirements run before
contracts and the body, and the same requirement can be installed across a layer of operations.

Ontahí now provides a provider-neutral Principal and `app.require.authenticated()` for the basic
authentication gate. Authorization authoring is still being consolidated. `todoListWritesEnabled`
above therefore stands for a host-supplied policy requirement; this chapter does not invent a final
authorization DSL. See [Authentication and Principals](../03-runtimes/04-authentication-and-principals.md)
for the settled authentication path.

## The operation execution envelope

An operation currently has these distinct extension points:

| Surface               | Responsibility                                                                 |
| --------------------- | ------------------------------------------------------------------------------ |
| `input`               | Describe and validate admissible values.                                       |
| `requires`            | Gate whether execution may be attempted in the current context.                |
| named `contracts.pre` | Portable input conditions compiled to reflected Model Expression metadata.     |
| `contract(...)`       | Explicit opaque server-only pre/post checks.                                   |
| `concerns`            | Wrap execution with cross-cutting behavior such as rate limiting or telemetry. |
| success effects       | Emit events or run follow-up work only after a successful result.              |

The runtime order is input validation, requirements, portable preconditions, opaque contract
checks around the body, then success effects. For `operation.atomic(...)`, requirements, portable
conditions, opaque pre/body/post checks, and their Data Graph work share the declared transaction.
Cache invalidation and host hooks happen after successful execution.

An atomic Operation may also declare `execution.retry`. Every explicitly eligible typed failure
starts a new attempt with a fresh transaction boundary: failed Data Graph work rolls back, the next
attempt begins from committed state, and only the successful attempt's effect intents are
published. Attempts stop at `execution.retry.maxAttempts`; the final attempt's failure is returned
unchanged and is marked internally as `retry-exhausted` evidence. Cancelling an immediate
invocation interrupts an active attempt or pending backoff without starting the next attempt. Retry
does not make external effects exactly once; keep irreversible calls outside the
retried body unless they supply their own idempotency or reconciliation contract. A retrying atomic
Operation currently fails closed when invoked inside an existing atomic boundary because Ontahí
does not yet claim nested savepoint semantics.

### Model-backed operations and context views

Inside an Entity's `operations` callback, `operation.model` reuses the operation's input
and output schemas when it calls the configured provider. The `context` function can
read a projection through a top-level `graphSchema.ref` input:

```ts
context: ({ list }) => list.read(SuggestionContext);
```

The hydrated input method `read(view)` returns an Effect that yields the projected entity
or `null` if the reference does not identify a row. It reads through the current operation's
graph runtime. The portable reference retains its original wire shape. Use a bounded view
and apply any domain-specific limits before sending its result to the provider.

The optional `validate(output, context, input)` checks the provider result against domain
rules after schema parsing. For example, Todo rejects a title already present in the list.
The optional `fallback({ input, context })` runs when the host has no model provider.
It receives the same assembled context and returns a value satisfying the operation's output.

An Operation may colocate several compatible implementations and select one statically without
changing its contract or invocation surface:

```ts
defineDomainOperation({
  input: AnalyzeInput,
  output: Analysis,
  implementations: {
    local: { kind: 'code', run: analyzeLocally },
    model: {
      kind: 'model',
      run: modelOperation({
        /* provider and bounded context */
      }),
    },
  },
  dispatch: { use: 'model' },
});
```

The selected implementation is trusted declaration metadata and is recorded on each execution
attempt. Callers cannot choose it through Operation input. Keep using `run` for the ordinary
single-implementation case. Static selection does not imply fallback, feature flags, A/B rollout,
or simultaneous execution.

When the host environment should choose the implementation, declare a trusted binding instead of
hard-coding `dispatch.use`:

```ts
const Analysis = entity({
  // ...
  operations: ({ app }) => ({
    summarize: app.operation.define({
      implementations: {
        local: { kind: 'code', run: summarizeLocally },
        model: { kind: 'model', run: summarizeWithModel },
      },
      dispatch: operationBinding('analysis'),
    }),
  }),
});

const application = ontahi({
  // ...
  operationBindings: { analysis: 'model' },
});
```

Environment bindings resolve once while the application graph is composed. Missing bindings and
unknown implementation names fail application startup. `graph.describe()` reports the selected
implementation and whether selection was static or supplied by an environment binding. This is
static host composition, not caller-controlled routing, feature flagging, fallback, or per-request
dispatch.

`concerns: [...]` is the current middleware seam: a concern receives the next computation and can
act before it, after it, or around a failure. A success effect is different. The operation body
returns it alongside its value, and the runtime executes it only after the body and postconditions
succeed:

```ts
return app.effects.withEffects(created, [
  app.effects.event({
    type: 'todo_list.created',
    listId: created.id,
  }),
]);
```

`concerns`, success-effect intents, and imperative hooks such as `onSuccess` exist, but are the most
transitional part of this surface. Prefer semantic inputs, requirements, contracts, and emitted
events where they fit; use custom middleware and hooks narrowly until their graph-native form is
settled.

## Keep the two failures distinct

```ts
const invalid = await TodoList.createList({
  id: 'A',
  name: 'Archive',
});

if (!invalid.ok && invalid.kind === 'input_invalid') {
  console.error(invalid.issues[0]?.message);
}

const duplicate = await TodoList.createList({
  id: crypto.randomUUID(),
  name: 'Research',
});

if (
  !duplicate.ok &&
  duplicate.kind === 'failed' &&
  duplicate.failure.reason === 'todo_list_name_taken'
) {
  console.error(duplicate.message);
}
```

`input_invalid` means the value was outside the declared input set and the operation did not
start. `failed` means execution began and produced an expected domain answer.

## A precondition is not a uniqueness invariant

Two concurrent `create` operations can both observe that a name is available. A precondition makes
the dynamic rule and its failure explicit, but it does not make the read and insert atomic by
itself.

The same distinction applies to Relation state. A conditional Relationship Command such as
`assign(next, { ifCurrent: previous })` can ask its provider to compare and change one edge
atomically because that guard is part of the structural command. An Operation precondition that
resolves a Ref and then runs several independent Commands has not acquired that guarantee merely
because it ran first.

When several reads and mutations jointly define valid state, put them in an
`operation.atomic(...)` body. The Operation runner opens or reuses the compositional transaction
on a runtime that provides it; PostgreSQL currently does, while Supabase/PostgREST does not turn
several requests into one rollback unit. See [Relations](03-relations.md) and
[Runtime Composition and Capabilities](../03-runtimes/01-runtime-composition-and-capabilities.md).

True uniqueness wants to live as a declarative Entity invariant interpreted by storage. Ontahí
does not yet expose that settled model. Until it does, the database constraint remains the final
authority, and the operation must translate its violation into the same expected domain failure.

The remaining invocation shapes keep their existing meaning:

- `rejected`: the runtime refused the invocation before the operation body.
- `errored`: an unexpected defect or runtime failure occurred.

Use `app.operation.fail(...)` inside `run` when an expected domain answer only becomes known during
the body. Keep authorization pressure in `requires` while its policy API matures.
