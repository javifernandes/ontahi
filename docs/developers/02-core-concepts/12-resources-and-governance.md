# Resources and Governance

A runtime **Resource** is a dependency the application uses to carry out work. A search API finds
documents, an object store holds files, and a model provider generates output. **Resource
Governance** determines whether an execution can spend an attempt, who pays for it, and what
evidence the runtime can disclose. The host supplies the implementation and credentials.
See [Runtime Composition and Capabilities](../03-runtimes/01-runtime-composition-and-capabilities.md).

## Declare the contract and bind an implementation

Suppose a Search Operation uses a paid catalog API. Give the dependency an application-owned
interface and a stable binding ID. The interface describes the capability the Operation needs.
Ontahí supplies the typed reference and resolver. The application defines what the resolved
value must implement.

```ts
import {
  resolveResourceBinding,
  resourceBinding,
  withServiceResourceAttempt,
  type ResourceBindingResolver,
} from '@ontahi/core/runtime/server';

interface CatalogSearch {
  search(term: string): Promise<unknown>;
}

const catalogSearch = resourceBinding<CatalogSearch>('catalog.search');

const bindCatalog =
  (apiKey: string): ResourceBindingResolver<CatalogSearch> =>
  () => ({
    async search(term) {
      const url = new URL('https://catalog.example.test/search');
      url.searchParams.set('q', term);
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });

      if (!response.ok) {
        throw Object.assign(new Error(`Catalog request failed (${response.status})`), {
          status: response.status,
          retryAfter: response.headers.get('Retry-After'),
        });
      }

      return response.json();
    },
  });

const searchCatalog = async (term: string) => {
  const catalog = await resolveResourceBinding(catalogSearch);
  return withServiceResourceAttempt(
    { resourceId: catalogSearch.id, provider: 'example-catalog', action: 'search' },
    () => catalog.search(term),
  );
};
```

The example leaves the JSON payload as `unknown`. A real Operation validates it before
returning its declared result. Put the attempt wrapper around each provider call so a retry
requests admission again. A resolver receives the current Principal and an optional trusted
binding scope. It can select the provider configuration for that context. Ontahí reuses the
resolved binding within the invocation.

## Install limits and quota at the server boundary

The example below wraps the host's normal invocation of the authorized Search Operation.
Register the server Entity `ResourceQuota` in the application and map it through the host's
storage and migrations. Provision one row per `(subjectId, resourceId)` with a nonnegative
`remaining` balance and a unique constraint on that pair. For example, a workspace might start
with 100 catalog attempts.

```ts
import {
  projectCurrentResourceEvidence,
  withInvocationContext,
  withServiceResourceLimits,
  withServiceResourceQuota,
  type Principal,
  type ServiceResourceQuotaBinding,
} from '@ontahi/core/runtime/server';

const invokeCatalogOperation = <T>(
  principal: Principal,
  quotaSubjectId: string,
  storage: ServiceResourceQuotaBinding['storage'],
  apiKey: string,
  invokeOperation: () => Promise<T>,
) =>
  withInvocationContext(
    {
      principal,
      resourceBindings: { [catalogSearch.id]: bindCatalog(apiKey) },
      resourceEvidenceDisclosure: 'summary',
    },
    () =>
      withServiceResourceLimits(catalogSearch.id, { maxAttempts: 2 }, () =>
        withServiceResourceQuota(
          { resourceId: catalogSearch.id, subjectId: quotaSubjectId, storage },
          async () => {
            const result = await invokeOperation();
            return { result, resourceEvidence: projectCurrentResourceEvidence() };
          },
        ),
      ),
  );
```

The host derives `quotaSubjectId` from trusted state, such as the workspace that pays for this
invocation. The Search Operation authorizes access to the requested document scope before calling
`searchCatalog`. A reusable Operation `requires` gate can apply that policy. The Principal
identifies the actor, the policy decides which documents they can search, and the Resource quota
decides whether the paying workspace has another attempt available.
See [Operation requirements](08-operation-contracts-and-failures.md#gate-execution-with-requirements)
and [Authentication and Principals](../03-runtimes/04-authentication-and-principals.md).

`withServiceResourceLimits` caps attempts within the execution. Nested limits can narrow that
ceiling. When a quota binding is present, the attempt wrapper also reserves one unit from the
stored balance with a conditional Entity mutation before contacting the provider. A missing or
empty balance denies admission. Once reserved, the unit stays charged even if the provider
returns an error or the Operation fails later.

## Where the UnitOfWork fits

The [UnitOfWork](../03-runtimes/01-runtime-composition-and-capabilities.md#reuse-resolved-refs-inside-one-unitofwork) reuses authorized
Ref resolution and contextual resources during execution. The provider binding resolves through
the invocation context. For quota reservation, pass the root Data Graph storage. Ontahí commits
the debit independently and rejects quota-bound provider attempts inside an active Data Graph
transaction.

For a Search Operation that also persists results, call the provider outside the transaction,
then open a graph transaction for the result writes if your storage supports one. Rolling back
those writes leaves the quota reservation and any provider-side charges in place.

## Read the balance, evidence, and provider limits

| Question                                                    | API or contract                                                                                                                                                                        |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How many attempts may this subject still spend?             | Read `ResourceQuota.remaining` with an authorized Data Graph Query filtered by `subjectId` and `resourceId`. Expose the balance through a host-defined read Operation or Query policy. |
| What did this invocation attempt?                           | Read `projectCurrentResourceEvidence()` inside the invocation. Standard Operation invocation results through Runtime Protocol can carry `resourceEvidence`.                            |
| Can this actor search these documents or view this balance? | Apply the relevant Operation requirement or graph-read policy using the current Principal. A balance grants spending capacity only.                                                    |

For example, a host can use the following selection inside an authorized quota-read Operation.
Resolve the subject from the Principal or verify that the caller may inspect that subject before
running the Query.

```ts
import { query } from '@ontahi/core';
import { ResourceQuota } from '@ontahi/core/runtime/server';

const catalogBalance = (subjectId: string) =>
  query(ResourceQuota)
    .where(quota => quota.subjectId.eq(subjectId))
    .where(quota => quota.resourceId.eq(catalogSearch.id))
    .select(quota => ({ remaining: quota.remaining }))
    .first();

// The authorized Operation can read it with application.graph.read(catalogBalance(subjectId)).
```

The host chooses `none`, `summary`, or `debug` disclosure. A service summary reports attempts,
failures when present, and duration when available. Debug evidence can include attempt identity,
correlation, and the owning Operation. Use stable, non-secret IDs for resource, provider, and
action. Keep credentials, request data, and provider headers in the adapter.

The upstream API can have a separate rate limit, for example 60 requests per minute across the
whole provider account. It can return `429 Too Many Requests` with `Retry-After: 15` to ask the
caller to wait 15 seconds. `Retry-After` also accepts an HTTP date.
See [RFC 6585 §4](https://www.rfc-editor.org/rfc/rfc6585.html#section-4) and
[RFC 9110 §10.2.3](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3).

Providers may also publish quota headers. The IETF draft defines `RateLimit-Policy` for
advertised policies and `RateLimit` for observed availability. A provider adopting the draft
could report a 60-request minute policy with 12 requests currently available:

```http
RateLimit-Policy: "catalog-minute";q=60;w=60
RateLimit: "catalog-minute";a=12
```

Read the provider's documented
format and normalize it in the adapter. A provider's remaining allowance describes its own
partition and window. The application's `ResourceQuota.remaining` describes its paying subject.
Ontahí leaves provider header parsing, retry scheduling, and periodic quota refills to the host.
See the [IETF RateLimit fields draft](https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/).

## Relate service usage to model usage

Both roles in [Models and Intent](11-models-and-intent.md) consume resources. Intent Resolution
owns attempts made while interpreting a request. A model-backed Operation owns attempts made
while executing its contract. Model adapters can attach provider-reported measurements such as
token counts. The service wrapper records attempt outcomes and time.

`ResourceQuota` stores a balance for governed service attempts. A historical ledger,
cross-resource cost reporting, automatic provider reconciliation, and monetary budgets still
require host-owned accounting. A usage summary describes an execution. A quota row describes
what remains available.
