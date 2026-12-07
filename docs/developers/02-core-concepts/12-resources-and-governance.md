# Resources and Governance

A runtime Resource is something the application uses to carry out work. A provider supplies model
generation, a managed search service answers queries, and an object store holds files or working
state. [Runtime Composition and Capabilities](../03-runtimes/01-runtime-composition-and-capabilities.md)
explains how the host supplies these dependencies.

Resource Governance controls how an execution consumes a Resource. It covers admission, limits,
attribution, and the usage evidence the runtime can disclose.

## Follow a search request

Suppose an application implements a document search Operation with a paid HTTP search service.
The Operation declares the search input and result. The host supplies the endpoint and credentials
and configures how many attempts the invocation may make.

1. Authority checks whether the Principal can search the requested document scope.
2. Resource Governance checks whether another request fits the invocation's attempt limit.
3. If admitted, the request consumes one attempt, even if the provider fails.
4. The runtime attributes the attempt to the owning Operation and can report its outcome and duration.

A retry requests a new attempt under the same limit. An authorized search can therefore exhaust
its resource allowance, and an available allowance still requires authorization to search.

## Attribute use and disclose evidence

The runtime gives each admitted attempt an identity and correlates it with the work that caused it.
A trusted nested scope may narrow the host's limit. The host controls whether clients receive no
evidence, an aggregate summary, or bounded debug detail. Usage evidence travels alongside the
semantic result. Credentials and request payloads stay outside that evidence.

## Apply the same rules to model providers

Both roles described in [Models and Intent](11-models-and-intent.md) can consume model resources. An Intent
Resolution activity owns attempts made while interpreting a request. A model-backed Operation
owns attempts made while carrying out its contract. Model adapters may add provider-reported
measurements such as token counts. Missing measurements remain absent.

The current alpha demonstrates shared admission, attribution, and evidence for model calls and a
governed HTTP service. Model limits include invocation-scoped attempt and output-token ceilings.
Persistent accounting across invocations and monetary budgets remain open work.
