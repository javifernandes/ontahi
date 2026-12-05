import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import {
  createInMemoryDataGraphStorage,
  InMemoryDataGraphError,
} from '../../../data-graph/index.js';
import { withDataGraph, withDataGraphTransaction } from '../data-graph.js';
import { runServerEffect } from '../runtime-effect.js';

import { withServiceResourceAttempt } from './resource-attempt.js';
import {
  ResourceQuota,
  ServiceResourceQuotaExhaustedError,
  withServiceResourceQuota,
} from './resource-quota.js';

const resourceId = 'translation';
const subjectId = 'customer';
const quota = { id: 'quota', subjectId, resourceId, remaining: 1 };

const createStorage = (rows = [quota]) =>
  createInMemoryDataGraphStorage({ entities: [ResourceQuota], dataset: { ResourceQuota: rows } });

describe('service Resource quota', () => {
  it('charges the active Entity once before the provider runs, even when the provider fails', async () => {
    const storage = createStorage();
    const provider = vi.fn(async () => {
      expect(storage.dataset.ResourceQuota).toEqual([{ ...quota, remaining: 0 }]);
      throw new Error('provider failed');
    });

    await withServiceResourceQuota({ storage, subjectId, resourceId }, async () => {
      await expect(withServiceResourceAttempt({ resourceId }, provider)).rejects.toThrow(
        'provider failed',
      );
      await expect(withServiceResourceAttempt({ resourceId }, provider)).rejects.toMatchObject({
        code: 'service_resource_quota_exhausted',
        resourceId,
      });
    });

    expect(provider).toHaveBeenCalledOnce();
  });

  it('rejects missing and duplicate balances before a provider call', async () => {
    const provider = vi.fn(async () => 'translated');
    const invoke = (storage: ReturnType<typeof createStorage>) =>
      withServiceResourceQuota({ storage, subjectId, resourceId }, () =>
        withServiceResourceAttempt({ resourceId }, provider),
      );

    await expect(invoke(createStorage([]))).rejects.toBeInstanceOf(
      ServiceResourceQuotaExhaustedError,
    );
    await expect(invoke(createStorage([quota, { ...quota, id: 'duplicate' }]))).rejects.toThrow(
      'Duplicate ResourceQuota',
    );
    expect(provider).not.toHaveBeenCalled();
  });

  it('rereads a conditional write conflict and surfaces other storage errors', async () => {
    const storage = createStorage();
    const runtime = storage.createRuntime();
    const mutate = vi.fn(runtime.runEntityMutationCommand);
    const configured = {
      storage: { createRuntime: () => ({ ...runtime, runEntityMutationCommand: mutate }) },
      subjectId,
      resourceId,
    };
    const provider = vi.fn(async () => 'translated');
    const invoke = () =>
      withServiceResourceQuota(configured, () =>
        withServiceResourceAttempt({ resourceId }, provider),
      );

    mutate.mockImplementationOnce(() =>
      Effect.fail(
        new InMemoryDataGraphError('write conflict', 'entity_mutation_condition_not_met'),
      ),
    );
    await expect(invoke()).resolves.toBe('translated');
    expect(mutate).toHaveBeenCalledTimes(2);

    storage.dataset.ResourceQuota = [quota];
    mutate.mockImplementationOnce(() =>
      Effect.fail(new InMemoryDataGraphError('write failed', 'invalid_command')),
    );
    await expect(invoke()).rejects.toThrow('write failed');
    expect(provider).toHaveBeenCalledOnce();
  });

  it('rejects the governed call inside an active Data Graph transaction', async () => {
    const storage = createStorage();
    const provider = vi.fn(async () => 'translated');

    await expect(
      withServiceResourceQuota({ storage, subjectId, resourceId }, () =>
        runServerEffect(
          withDataGraphTransaction(
            Effect.tryPromise({
              try: () => withServiceResourceAttempt({ resourceId }, provider),
              catch: cause => cause,
            }),
          ),
          {
            scope: 'tests.resource-quota',
            concerns: [withDataGraph({ createRuntime: storage.createRuntime })],
          },
        ),
      ),
    ).rejects.toThrow('must reserve quota outside a Data Graph transaction');

    expect(provider).not.toHaveBeenCalled();
    expect(storage.dataset.ResourceQuota).toEqual([quota]);
  });
});
