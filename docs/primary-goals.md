# Ontahí Primary Goals

These candidate goals explain why Ontahí needs particular capabilities and where those
capabilities earn their place in the architecture. A goal can motivate several models, and a
model can serve several goals. The [Vision](./vision.md) describes the architecture and its
existing proofs. This note proposes criteria for evaluating both.

| Candidate goal         | Desired property                                                                              | Evidence to look for                                                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Semantic Independence  | A system retains its meaning across implementations.                                          | Independent bindings preserve the same public semantic contract.                                                                           |
| Execution Independence | A system retains its declared behavior across compatible execution placements and topologies. | A placement change preserves results, authority and failure guarantees, with unsupported capabilities made explicit.                       |
| System Integrity       | Declared invariants and guarantees hold across actions, failures and transformations.         | Tests exercise concurrent changes, rollback or recovery at the boundary that owns each guarantee.                                          |
| Semantic Observability | People and agents can inspect structure and behavior in domain terms.                         | A runtime observation can be correlated with a named Operation, execution and placement while retaining the underlying technical evidence. |
| Experimental Evolution | Deliberate changes produce knowledge about how a system behaves.                              | A bounded comparison tests a hypothesis and records a result that informs a decision, including inconclusive results.                      |

## Architectural checks

**Placement and guarantees.** The [distributed execution topology plan](../plans/backlog/142h-distributed-execution-topologies.md)
offers a case for Execution Independence. Compare the same Operation across two placements.
Record which guarantees must travel with its contract and which properties may vary, such as
latency. A placement that cannot provide a required guarantee exposes a compatibility limit.

**Integrity boundaries.** The [Unit Of Work model](../atlas/items/model/unit-of-work.md)
identifies a shared runtime resource and identity scope. An execution identifies a particular
run. A transaction can use a child Unit Of Work to isolate provider resources and enforce its
transactional guarantees. Durable state supports continuation and recovery across invocation
lifetimes. Effect delivery has its own commit and retry boundary. Trace guarantees to their
owners before drawing conclusions about a change in lifetime or placement.

**Observation and evidence.** The [Runtime Protocol](../atlas/items/application-architecture-surface/runtime-protocol.md)
supplies semantic context for runtime signals. A retry signal can identify an execution attempt.
Establishing successful recovery additionally requires an observed outcome. A merged PR can
show delivery of instrumentation, while an observed execution can test whether that
instrumentation makes a failure intelligible.

## Open conceptual question

Experimental Evolution may sit alongside the other four goals, or experimentation may be a
mechanism within Intentional Evolution, an overarching aim enabled by independence, integrity
and observability. Compare both readings against changes driven by evidence, including changes
that require a deliberate decision but no controlled experiment. The working set carries no
chosen hierarchy.

Ontahí describes and executes the system. Atlas can preserve the reasons for change, the work
undertaken and what the resulting evidence warrants. The same questions can be asked of Atlas
as an Ontahí application.
