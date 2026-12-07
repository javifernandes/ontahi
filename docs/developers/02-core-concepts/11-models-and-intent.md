# Models and Intent

Ontahí uses the word _model_ in two different senses that must remain distinct.

The **application model** is the declared language of the system: Entities, Fields, Relations,
Selections, Queries, Commands, Operations, contracts, authority, and events. A **generative model**
is one possible runtime interpreter of intentions expressed against that language. It does not
replace the application model and does not become a second source of domain truth.

That distinction is the basis of Ontahí's model support:

> Model the domain and its behavior once. Let code, people, external systems, or models interpret
> bounded parts of it under the same contracts.

## The application model is the semantic ground

An Entity model says what exists and how it is related. Queries and Commands describe portable
data interactions. Operations name application behavior with typed inputs, outputs, failures,
contracts, authority, and effects.

A model provider should therefore receive a projection of existing declarations rather than an
independently authored collection of prompts, tools, and mutation schemas. The projection may
narrow or present the application differently for one task, but its Fields, Refs, Selections,
Operations, and mutation affordances retain their original identity.

This is why model output is never authority. It may propose an invocation, produce the typed result
of a model-backed implementation, or request an exposed tool. Ontahí still validates the result and
executes effects through the canonical application runtime.

## Two places for a generative model

A generative model can participate on either side of a typed Operation Invocation.

### Resolve intention into an invocation

Text, voice, or conversation is fuzzy ingress. An **Intent Resolver** may interpret it as one
canonical Operation Invocation or as a bounded choice between valid invocations. The resolver is
answering _what does the caller mean to do?_

The resolved invocation contains the same Operation identity and typed input that code, a UI, or a
workflow would supply. Schema validation proves that the proposal is well formed; authority and
policy decide whether it may run. Neither proves that the resolver understood the human correctly,
so ambiguous intent may require an explicit Interaction before dispatch.

### Implement an operation

A **model-backed Operation** begins after the semantic intention is already known. The caller
invokes an ordinary Operation; runtime composition selects a code-backed, model-backed, external,
or composed implementation without changing the public contract. Here the model is answering
_how is this declared behavior carried out?_

An Operation can keep several compatible implementations and select one statically or through a
trusted environment binding. The caller cannot choose a privileged implementation through the
Operation input. See [Operation Contracts and Failures](08-operation-contracts-and-failures.md)
for the executable declaration surface.

Intent Resolution and model-backed execution may appear in the same path, but they are independent:

```mermaid
flowchart TB
  Fuzzy["Text / voice / conversation"] --> Resolve["Intent Resolution"]
  Typed["Code / UI / workflow"] --> Invocation["Typed Operation Invocation"]
  Resolve --> Invocation
  Invocation --> Authority["Authority: may this intention run?"]
  Authority --> Binding["Implementation binding"]
  Binding --> Code["Code"]
  Binding --> Model["Generative model"]
  Binding --> External["External system"]
  Model --> Result["Validated result / canonical effects"]
  Code --> Result
  External --> Result
```

Resolving intent does not imply that a model implements the selected Operation. A model-backed
Operation does not imply that its invocation came from natural language.

## Govern model use

Intent Resolution and model-backed Operations both consume provider capacity. The runtime admits
and attributes each provider attempt to the work that caused it. It also controls which usage
evidence callers can see. [Resources and Governance](12-resources-and-governance.md) explains the same lifecycle for
model providers and other services.

Continue with [AI Operations](../05-further-directions/02-ai-operations.md) for agentic execution
and longer-running model work.
