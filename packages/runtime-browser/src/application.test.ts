import { Effect } from 'effect';
import { expect, it } from 'vitest';
import { createEntityRef, entity, field, graphSchema, mutateEntity, query } from '@ontahi/core';
import { defineDomainOperationImplementation } from '@ontahi/core/runtime/operation-host';
import { runBrowserEffect } from '@ontahi/core/runtime/browser';

import { createBrowserApplication, createBrowserOperationClient } from './application.js';
import { createLocalStoragePersistence } from './local-storage.js';

it('resolves existing participants by default and hydrates the next application instance', async () => {
  const Counter = entity('Counter', { id: field.id(), count: field.number() });
  const commands = mutateEntity(Counter);
  const ref = createEntityRef(Counter, { id: 'example' });
  const values = new Map<string, string>();
  const storage = createLocalStoragePersistence({
    namespace: 'counter-app',
    storage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
      removeItem: key => {
        values.delete(key);
      },
    },
  });
  const create = () =>
    createBrowserApplication({
      entities: [{ definition: Counter }],
      storage,
      bind: ({ graph }) => ({
        Counter: {
          create: defineDomainOperationImplementation({
            run: () => graph.runEntityMutationCommand(commands.create({ id: 'example', count: 0 })),
          }),
          increment: defineDomainOperationImplementation({
            input: graphSchema.object({ counter: graphSchema.existingRef(Counter) }),
            run: ({ counter }: { counter: { count: number; ref: typeof ref } }) =>
              graph
                .runEntityMutationCommand(
                  commands.update(counter.ref, { count: counter.count + 1 }),
                )
                .pipe(Effect.as({ count: counter.count + 1 })),
          }),
        },
      }),
    });
  const invoke = createBrowserOperationClient((await create()).transport);
  await invoke('Counter.create', {});
  await expect(invoke('Counter.increment', { counter: ref })).resolves.toEqual({ count: 1 });
  await expect(
    runBrowserEffect((await create()).graph.get(query(Counter), undefined)),
  ).resolves.toEqual({
    id: 'example',
    count: 1,
  });
});
