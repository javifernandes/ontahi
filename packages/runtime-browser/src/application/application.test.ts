import {
  createEntityRef,
  entity,
  field,
  graphSchema,
  mutateEntity,
  query,
  relationshipSet,
} from '@ontahi/core';
import { defineDomainOperationImplementation } from '@ontahi/core/runtime/operation-host';
import { Deferred, Effect, Fiber, Stream } from 'effect';
import { expect, it, vi } from 'vitest';

import { createLocalStorage } from '../storage/local-storage.js';

import { createBrowserApplication, createBrowserOperationClient } from './application.js';

it('rejects bare generator handlers during browser application binding', async () => {
  const Item = entity('GeneratorItem', { id: field.id() });
  await expect(
    createBrowserApplication({
      entities: [{ definition: Item }],
      bind: () => ({
        GeneratorItem: {
          inspect: defineDomainOperationImplementation({
            *run() {
              yield* Effect.succeed('value');
              return { value: 'inspected' };
            },
          }),
        },
      }),
    }),
  ).rejects.toThrow('Browser operation GeneratorItem.inspect must return an Effect');
});

it('rejects an invalid initial durable checkpoint before creating a run', async () => {
  const Item = entity('DurableItem', { id: field.id() });
  const create = vi.fn(() => Effect.dieMessage('Unexpected Task admission'));
  const app = await createBrowserApplication({
    entities: [{ definition: Item }],
    durableTasks: { registerTask: () => undefined, taskStorage: { create } },
    bind: () => ({
      DurableItem: {
        generate: defineDomainOperationImplementation({
          durable: {
            runtime: 'in-process',
            execution: { initial: () => ({ step: '' }), steps: {} },
          },
          run: () => Effect.dieMessage('Expected checkpoint execution'),
        }),
      },
    }),
  });
  await expect(
    createBrowserOperationClient(app.transport)('DurableItem.generate', {}),
  ).rejects.toThrow('Worker execution requires a valid explicit Task.');
  expect(create).not.toHaveBeenCalled();
});

it('publishes the restored snapshot to active graph observers on rollback', async () => {
  const Item = entity('ObservedItem', { id: field.id() });
  const initial = Effect.runSync(Deferred.make<void>());
  const tentative = Effect.runSync(Deferred.make<void>());
  const app = await createBrowserApplication({
    entities: [{ definition: Item }],
    bind: ({ graph }) => ({
      ObservedItem: {
        createThenFail: defineDomainOperationImplementation({
          run: () =>
            graph
              .runEntityMutationCommand(mutateEntity(Item).create({ id: 'one' }))
              .pipe(
                Effect.zipRight(Deferred.await(tentative)),
                Effect.zipRight(Effect.fail(new Error('Transaction rejected'))),
              ),
        }),
      },
    }),
  });
  const updates = Effect.runFork(
    app.observe(query(Item), undefined).pipe(
      Stream.tap(rows => Deferred.succeed(rows.length === 0 ? initial : tentative, undefined)),
      Stream.take(3),
      Stream.runCollect,
    ),
  );
  try {
    await Effect.runPromise(Deferred.await(initial));
    await expect(
      createBrowserOperationClient(app.transport)('ObservedItem.createThenFail', {}),
    ).rejects.toThrow('Transaction rejected');
    expect(Array.from(await Effect.runPromise(Fiber.join(updates)))).toEqual([
      [],
      [{ id: 'one' }],
      [],
    ]);
  } finally {
    await Effect.runPromise(Fiber.interrupt(updates));
  }
});

it('resolves existing participants by default and hydrates the next application instance', async () => {
  const Counter = entity('Counter', { id: field.id(), count: field.number() });
  const commands = mutateEntity(Counter);
  const ref = createEntityRef(Counter, { id: 'example' });
  const values = new Map<string, string>();
  const storage = createLocalStorage({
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
            run: () =>
              graph
                .runEntityMutationCommand(commands.create({ id: 'example', count: 0 }))
                .pipe(Effect.asVoid),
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
  await expect(invoke('Counter.create', {})).resolves.toBeUndefined();
  await expect(invoke('Counter.increment', { counter: ref })).resolves.toEqual({ count: 1 });
  await expect((await create()).read(query(Counter), undefined)).resolves.toEqual({
    id: 'example',
    count: 1,
  });
});

it('reuses an existing Ref across nested operation calls within an invocation', async () => {
  const Item = entity('Item', { id: field.id() });
  const ref = createEntityRef(Item, { id: 'one' });
  let lookups = 0;
  const input = graphSchema.object({
    item: graphSchema.existingRef(Item).resolveWith(() =>
      Effect.promise(async () => {
        lookups += 1;
        return { id: 'one' };
      }),
    ),
  });
  const inspect = defineDomainOperationImplementation({
    input,
    run: ({ item }: { item: { id: string } }) => Effect.succeed({ id: item.id }),
  });
  const application = await createBrowserApplication({
    entities: [{ definition: Item }],
    bind: ({ runNested }) => ({
      Item: {
        inspectTwice: defineDomainOperationImplementation({
          input,
          run: ({ item }: { item: { ref: typeof ref } }) => runNested(inspect, { item: item.ref }),
        }),
      },
    }),
  });
  const invoke = createBrowserOperationClient(application.transport);
  await expect(invoke('Item.inspectTwice', { item: ref })).resolves.toEqual({ id: 'one' });
  expect(lookups).toBe(1);
  await invoke('Item.inspectTwice', { item: ref });
  expect(lookups).toBe(2);
});

it('restores in-memory relationship facts when an invocation fails', async () => {
  const Tag = entity('Tag', { id: field.id() });
  const Item = entity('LinkedItem', { id: field.id() }).manyToMany('tags', Tag);
  const item = createEntityRef(Item, { id: 'item' });
  const tag = createEntityRef(Tag, { id: 'tag' });
  const command = relationshipSet(Item, 'tags', item).add(tag);
  const application = await createBrowserApplication({
    entities: [{ definition: Item }, { definition: Tag }],
    storage: {
      load: () => ({
        dataset: { LinkedItem: [{ id: 'item' }], Tag: [{ id: 'tag' }] },
        relationships: [],
      }),
      save: () => undefined,
    },
    bind: ({ graph }) => ({
      LinkedItem: {
        failAfterLink: defineDomainOperationImplementation({
          run: () =>
            graph
              .runManyToManyRelationshipCommand(command)
              .pipe(Effect.zipRight(Effect.fail(new Error('Rejected after link')))),
        }),
        link: defineDomainOperationImplementation({
          run: () =>
            graph.runManyToManyRelationshipCommand(command).pipe(
              Effect.map(outcome => ({
                added: outcome.status === 'applied' ? outcome.delta.added.length : 0,
              })),
            ),
        }),
      },
    }),
  });
  const invoke = createBrowserOperationClient(application.transport);
  await expect(invoke('LinkedItem.failAfterLink', {})).rejects.toThrow('Rejected after link');
  await expect(invoke('LinkedItem.link', {})).resolves.toEqual({ added: 1 });
});

it('detaches declared many-to-many links before saving an endpoint deletion', async () => {
  const Tag = entity('DetachTag', { id: field.id() });
  const Item = entity('DetachItem', { id: field.id() }).manyToMany('tags', Tag, {
    onDelete: 'detach',
  });
  const item = createEntityRef(Item, { id: 'item' });
  const tag = createEntityRef(Tag, { id: 'tag' });
  const entities = [{ definition: Item }, { definition: Tag }];
  const values = new Map<string, string>();
  const storage = createLocalStorage({
    namespace: 'detach',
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
  storage.save(entities, {
    dataset: { DetachItem: [{ id: 'item' }], DetachTag: [{ id: 'tag' }] },
    relationships: [],
  });
  const application = await createBrowserApplication({
    entities,
    storage,
    bind: ({ graph }) => ({
      DetachItem: {
        link: defineDomainOperationImplementation({
          run: () =>
            graph
              .runManyToManyRelationshipCommand(relationshipSet(Item, 'tags', item).add(tag))
              .pipe(Effect.asVoid),
        }),
        deleteTag: defineDomainOperationImplementation({
          run: () =>
            graph.runEntityMutationCommand(mutateEntity(Tag).delete(tag)).pipe(Effect.asVoid),
        }),
      },
    }),
  });
  const invoke = createBrowserOperationClient(application.transport);
  await invoke('DetachItem.link', {});
  expect((await storage.load(entities)).relationships).toHaveLength(1);
  await invoke('DetachItem.deleteTag', {});
  expect(await storage.load(entities)).toEqual({
    dataset: { DetachItem: [{ id: 'item' }], DetachTag: [] },
    relationships: [],
  });
});
