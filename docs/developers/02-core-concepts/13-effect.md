# Effect

An `Effect<A, E, R>` describes a computation. When run, it can succeed with an `A` or fail
with an expected error `E`, and it may require services `R`. The runtime also tracks defects
and interruption separately from expected errors. Calling an async function starts its work
and returns a Promise for its outcome. An Effect gives Ontahí a computation it can compose
before starting it.

## One execution interface for different kinds of work

A precondition decides whether work may proceed, a read returns data, and a Command changes
the graph. An Operation body may sequence all three with a call to an external capability.
Their meanings and contracts differ. At execution time, they can all participate in the same
Effect program. A declarative condition, read, or Command retains its own representation until
Ontahí turns it into executable work.

That common interface lets a wrapper take the next computation and return a new computation
without knowing what the next step does or what value it returns. The same sequencing
primitive can run a check before the body, pass a read result to the next step, or stop the
sequence when a validation fails.

In an atomic Operation with retries, the retry policy wraps the whole attempt, including
its transaction.

```mermaid
flowchart TB
  subgraph retry["Retry policy"]
    subgraph attempt["One attempt"]
      subgraph transaction["Transaction"]
        begin["Begin transaction"] --> check["Check precondition"]
        check --> read["Read"] --> command["Run command"]
        command -->|Success| commit["Commit"]
        check -->|Failure| rollback["Roll back"]
        read -->|Failure| rollback
        command -->|Failure| rollback
      end
    end
    rollback --> decision{"Retryable failure and attempts left?"}
    decision -->|Yes| backoff["Wait for backoff"]
    backoff -->|New attempt| begin
  end
  commit --> success["Return success"]
  decision -->|No| failure["Return failure"]
```

- **Transactions and context.** The runner can execute composed graph work inside a transaction
  and use the outcome to commit or roll back. The browser runtime uses fiber-local context to
  make the current graph runtime available to the work running inside it.
- **Retries and backoff.** The Operation runner can execute a fresh attempt after a delay for
  failures selected by its retry policy. The policy applies at the attempt boundary. Composing
  an Effect does not make an external action safe to repeat.
- **Observability.** Ontahí can trace the execution it owns and classify the outcome, for example
  recording an expected business failure differently from an unexpected defect. Which spans
  exist depends on the instrumentation around the work.

## What you write

Return a single executable Command or read directly when it expresses the whole body. For
multiple dependent steps, the [Operations chapter](07-operations.md) shows how to use
`*run` and `yield*`. Each `yield*` composes an Effect and binds its success value for the
next step. Ontahí adapts the generator and runs the resulting program. The author chooses
which steps to compose and when, so this execution abstraction is visible in the body even
though callers can invoke the Operation with `await`.
