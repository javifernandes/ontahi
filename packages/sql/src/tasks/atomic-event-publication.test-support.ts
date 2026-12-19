import { field, graphSchema, query } from '@ontahi/core';
import {
  defineEvent,
  entity,
  failOperation,
  ontahi,
  publishEventAtomically,
} from '@ontahi/core/runtime/server';
import { Effect } from 'effect';
import { expect } from 'vitest';

import type { createEntityTasks } from './entity-storage.js';

type Binding = ReturnType<typeof createEntityTasks>;

export const createAtomicOrderTable = `
  CREATE TABLE atomic_event_orders (id TEXT PRIMARY KEY);
`;

export async function verifyAtomicEventPublication(
  open: () => Binding | Promise<Binding>,
  failEventWrite: () => Promise<() => Promise<void>>,
  caughtFailure: 'savepoint' | 'rollback' | 'savepoint-and-outer-rollback' = 'savepoint',
) {
  const OrderPlaced = defineEvent({
    id: 'AtomicEntityOrderPlaced',
    version: 1,
    description: 'An order was placed.',
    payload: graphSchema.object({ orderId: field.id() }),
  });
  const accepted: string[] = [];
  const Order = entity({
    name: 'AtomicEventOrder',
    fields: { id: field.id() },
    operations: ({ self, app, operation }) => {
      const orders = app.graph.defineEntity(self);
      return {
        placeWithFallback: operation.atomic({
          input: graphSchema.object({ id: field.id(), tryAnotherWrite: graphSchema.boolean() }),
          output: graphSchema.object({ id: field.id() }),
          *run({ id, tryAnotherWrite }) {
            yield* orders.insert({ id }).run();
            if (caughtFailure === 'rollback') {
              yield* publishEventAtomically(OrderPlaced.emit({ orderId: 'before-caught-failure' }));
            }
            const publication = yield* Effect.either(
              publishEventAtomically(OrderPlaced.emit({ orderId: id })),
            );
            if (
              publication._tag !== 'Left' ||
              publication.left.reason !== 'event_publication_failed'
            )
              return yield* Effect.dieMessage('Expected a handled publication failure.');
            if (tryAnotherWrite) {
              const write = yield* Effect.either(
                orders.insert({ id: 'after-caught-failure' }).run(),
              );
              if (write._tag !== 'Left')
                return yield* Effect.dieMessage('Write escaped a rolled-back transaction.');
            }
            return { id };
          },
        }),
        place: operation.atomic({
          input: graphSchema.object({ id: field.id(), reject: graphSchema.boolean() }),
          output: graphSchema.object({ id: field.id() }),
          *run({ id, reject }) {
            yield* orders.insert({ id }).run();
            yield* publishEventAtomically(OrderPlaced.emit({ orderId: id }));
            accepted.push(id);
            if (reject)
              return yield* failOperation('fixture_rejected', 'Reject after accepting the Event.');
            return { id };
          },
        }),
      };
    },
  });

  const first = await open();
  const observer = await open();
  if (!first.eventRuntime?.durableDelivery || !observer.eventRuntime?.deliveryInspection)
    throw new Error('Expected paired retained Event runtimes.');
  const app = ontahi({
    storage: first.storage,
    entities: [first.entity, Order],
    events: [OrderPlaced],
    eventRuntime: first.eventRuntime,
  });
  observer.storage.bindEntities?.([Order]);
  const readOrder = (id: string) =>
    Effect.runPromise(
      observer.storage.createRuntime().get(
        query(Order).where(row => row.id.eq(id)),
        undefined,
      ),
    );
  const register = (id: string) =>
    first.eventRuntime!.durableDelivery!.register({
      id,
      eventId: OrderPlaced.id,
      eventVersion: OrderPlaced.version,
    });
  const inspect = (id: string) =>
    observer.eventRuntime!.deliveryInspection!.inspect(id, { limit: 10 });

  expect(app.events.capabilities.atomicPublication).toBe(true);
  await register('atomic-order-existing-subscriber');
  const notified: Array<{ orderId: string; order: unknown }> = [];
  const subscriber = app.events.capabilities.liveSubscription
    ? app.events.subscribe(OrderPlaced, async ({ occurrence }) => {
        const { orderId } = occurrence.payload;
        try {
          notified.push({ orderId, order: await readOrder(orderId) });
        } catch (error) {
          notified.push({ orderId, order: String(error) });
        }
      })
    : undefined;
  try {
    const place = app.graph.entities.AtomicEventOrder.place;
    await expect(place({ id: 'committed', reject: false })).resolves.toMatchObject({ ok: true });
    await expect(readOrder('committed')).resolves.toEqual({ id: 'committed' });
    const deliveries = await inspect('atomic-order-existing-subscriber');
    expect(deliveries).toMatchObject([{ eventId: OrderPlaced.id, state: 'pending', attempt: 0 }]);
    if (subscriber)
      expect(notified).toEqual([{ orderId: 'committed', order: { id: 'committed' } }]);

    await expect(place({ id: 'operation-rolls-back', reject: true })).resolves.toMatchObject({
      ok: false,
      failure: { reason: 'fixture_rejected' },
    });
    expect(accepted).toEqual(['committed', 'operation-rolls-back']);
    await expect(readOrder('operation-rolls-back')).resolves.toBeNull();

    const restore = await failEventWrite();
    try {
      await expect(place({ id: 'event-fails', reject: false })).resolves.toMatchObject({
        ok: false,
        failure: {
          reason: 'event_publication_failed',
          message: expect.stringContaining('forced Event publication failure'),
        },
      });
      const fallback = app.graph.entities.AtomicEventOrder.placeWithFallback;
      await expect(
        fallback({ id: 'event-fails-handled', tryAnotherWrite: false }),
      ).resolves.toMatchObject({
        ok: caughtFailure !== 'rollback',
      });
      await expect(readOrder('event-fails-handled')).resolves.toEqual(
        caughtFailure !== 'rollback' ? { id: 'event-fails-handled' } : null,
      );
      if (caughtFailure === 'savepoint-and-outer-rollback') {
        await expect(
          fallback({ id: 'event-ends-transaction', tryAnotherWrite: true }),
        ).resolves.toMatchObject({ ok: false });
        await expect(readOrder('event-ends-transaction')).resolves.toBeNull();
        await expect(readOrder('after-caught-failure')).resolves.toBeNull();
      }
    } finally {
      await restore();
    }
    await expect(readOrder('event-fails')).resolves.toBeNull();
    expect(accepted).toEqual(['committed', 'operation-rolls-back']);
    await expect(inspect('atomic-order-existing-subscriber')).resolves.toEqual(deliveries);

    const unpaired = ontahi({
      storage: first.storage,
      entities: [first.entity, Order],
      events: [OrderPlaced],
      eventRuntime: observer.eventRuntime,
    });
    await expect(
      unpaired.graph.entities.AtomicEventOrder.place({
        id: 'unpaired-event-runtime',
        reject: false,
      }),
    ).resolves.toMatchObject({ ok: false, failure: { reason: 'execution_unavailable' } });
    await expect(readOrder('unpaired-event-runtime')).resolves.toBeNull();

    // A subscriber registered after rollback would backfill any leaked occurrence.
    await register('atomic-order-late-subscriber');
    const backfill = await inspect('atomic-order-late-subscriber');
    expect(backfill.map(item => item.occurrenceId)).toEqual(
      deliveries.map(item => item.occurrenceId),
    );
    if (subscriber)
      expect(notified).toEqual([{ orderId: 'committed', order: { id: 'committed' } }]);
  } finally {
    subscriber?.cancel();
  }
}
