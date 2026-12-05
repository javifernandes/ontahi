import { AsyncLocalStorage } from 'node:async_hooks';

import { Effect } from 'effect';

import { createEntityRef, field, mutateEntity, query } from '../../../data-graph/index.js';
import type { DataGraphRuntime } from '../../data/runtime.js';
import type { EntityMutationCommandExecutionRuntime } from '../../entity-mutation/command.js';
import { hasDataGraphTransactionScope } from '../data-graph.js';
import { entity } from '../entity.js';

const quotaFields = {
  id: field.id(),
  subjectId: field.string(),
  resourceId: field.string(),
  remaining: field.nonNegativeInteger(),
};

export const ResourceQuota: ReturnType<
  typeof entity<'ResourceQuota', typeof quotaFields, {}, {}, {}>
> = entity({ name: 'ResourceQuota', fields: quotaFields });

type QuotaRuntime = Pick<DataGraphRuntime<unknown>, 'run'> &
  EntityMutationCommandExecutionRuntime<unknown>;

export type ServiceResourceQuotaBinding = {
  readonly resourceId: string;
  /** Quota owner resolved by trusted host code. */
  readonly subjectId: string;
  /** Root application storage. Reservations commit independently of the Operation result. */
  readonly storage: { createRuntime(): QuotaRuntime };
};

export class ServiceResourceQuotaExhaustedError extends Error {
  readonly code = 'service_resource_quota_exhausted';

  constructor(readonly resourceId: string) {
    super(`Service Resource "${resourceId}" quota exhausted.`);
    this.name = 'ServiceResourceQuotaExhaustedError';
  }
}

const bindings = new AsyncLocalStorage<ReadonlyMap<string, ServiceResourceQuotaBinding>>();

export const withServiceResourceQuota = <TValue>(
  binding: ServiceResourceQuotaBinding,
  run: () => TValue,
): TValue => {
  const scoped = new Map(bindings.getStore());
  scoped.set(binding.resourceId, binding);
  return bindings.run(scoped, run);
};

export const reserveServiceResourceQuota = async (resourceId: string): Promise<void> => {
  const binding = bindings.getStore()?.get(resourceId);
  if (!binding) return;
  if (hasDataGraphTransactionScope()) {
    throw new Error(
      'A governed service attempt must reserve quota outside a Data Graph transaction.',
    );
  }

  const runtime = binding.storage.createRuntime();
  const selection = query(ResourceQuota)
    .where(row => row.subjectId.eq(binding.subjectId))
    .where(row => row.resourceId.eq(resourceId));

  for (;;) {
    const rows = await Effect.runPromise(runtime.run(selection, undefined));
    if (rows.length > 1)
      throw new Error('Duplicate ResourceQuota for the same subject and Resource.');
    const quota = rows[0];
    if (!quota || quota.remaining === 0) throw new ServiceResourceQuotaExhaustedError(resourceId);

    const reserved = await Effect.runPromise(
      runtime
        .runEntityMutationCommand(
          mutateEntity(ResourceQuota).update(
            createEntityRef(ResourceQuota, { id: quota.id }),
            { remaining: quota.remaining - 1 },
            { if: { subjectId: binding.subjectId, resourceId, remaining: quota.remaining } },
          ),
        )
        .pipe(
          Effect.as(true),
          Effect.catchAll(error =>
            typeof error === 'object' &&
            error !== null &&
            'reason' in error &&
            error.reason === 'entity_mutation_condition_not_met'
              ? Effect.succeed(false)
              : Effect.fail(error),
          ),
        ),
    );
    if (reserved) return;
  }
};
