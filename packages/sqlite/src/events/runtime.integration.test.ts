import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { verifyDurableEventRuntimeConformance } from '@ontahi/core/runtime/server';
import { expect, it, vi } from 'vitest';

import { createSqliteEventRuntime, type SqliteEventDatabase } from './index.js';

type Database = SqliteEventDatabase & { close(): void };
const native = process.getBuiltinModule('node:sqlite') as
  | { DatabaseSync: new (filename: string) => Database }
  | undefined;

it.skipIf(!native)(
  'passes durable Event Runtime conformance across SQLite connections',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-events-'));
    const connections: Database[] = [];
    try {
      const createRuntime = () => {
        const database = new native!.DatabaseSync(join(dir, 'events.sqlite'));
        connections.push(database);
        database.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
        return createSqliteEventRuntime({ database });
      };
      await verifyDurableEventRuntimeConformance({ createRuntime, identityPrefix: 'sqlite' });

      const runtime = createRuntime();
      const contender = createRuntime();
      const race = { id: 'competing', eventId: 'test.Ready', eventVersion: 1 };
      await runtime.durableDelivery!.register(race);
      const occurrence = await runtime.accept({
        kind: 'event-emission',
        eventId: race.eventId,
        eventVersion: 1,
        payload: {},
      });
      const contenders = await Promise.all([
        runtime.durableDelivery!.claim(race.id, { consumerId: 'first', leaseMs: 1000 }),
        contender.durableDelivery!.claim(race.id, { consumerId: 'second', leaseMs: 1000 }),
      ]);
      const claims = contenders.filter(claim => claim !== undefined);
      expect(claims).toHaveLength(1);
      expect(claims[0]?.delivery.occurrence.occurrenceId).toBe(occurrence.occurrenceId);

      await expect(
        runtime.deliveryInspection!.inspect('sqlite.terminal-failure', { limit: 10 }),
      ).resolves.toMatchObject([{ state: 'failed', failureReason: 'destination-rejected' }]);
      const subscription = { id: 'cancelled', eventId: 'test.Ready', eventVersion: 1 };
      await runtime.durableDelivery!.register(subscription);
      await runtime.accept({
        kind: 'event-emission',
        eventId: subscription.eventId,
        eventVersion: 1,
        payload: {},
      });
      await runtime.durableDelivery!.cancel(subscription.id);
      expect(
        await runtime.durableDelivery!.claim(subscription.id, {
          consumerId: 'test',
          leaseMs: 1000,
        }),
      ).toBeUndefined();
      await expect(
        runtime.durableDelivery!.register({ ...subscription, eventVersion: 2 }),
      ).rejects.toThrow('already registered differently');
    } finally {
      for (const database of connections) database.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it.skipIf(!native)('backfills only for a new or reactivated subscription', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-event-registration-'));
  const database = new native!.DatabaseSync(join(dir, 'events.sqlite'));
  try {
    const prepare = vi.spyOn(database, 'prepare');
    const runtime = createSqliteEventRuntime({ database });
    const delivery = runtime.durableDelivery!;
    const backfillIndex = prepare.mock.calls.findIndex(([sql]) =>
      sql.includes('AND subscription.id = ?'),
    );
    const backfill = vi.spyOn(prepare.mock.results[backfillIndex]!.value, 'run');
    const subscription = { id: 'late', eventId: 'test.Ready', eventVersion: 1 };
    const publish = () =>
      runtime.accept({
        kind: 'event-emission',
        eventId: subscription.eventId,
        eventVersion: subscription.eventVersion,
        payload: {},
      });
    const early = await publish();
    await delivery.register(subscription);
    expect(backfill).toHaveBeenCalledTimes(1);
    await delivery.register(subscription);
    expect(backfill).toHaveBeenCalledTimes(1);

    await delivery.cancel(subscription.id);
    const inactive = await publish();
    await delivery.register(subscription);
    expect(backfill).toHaveBeenCalledTimes(2);
    const records = await runtime.deliveryInspection!.inspect(subscription.id, { limit: 10 });
    expect(records.map(record => record.occurrenceId).sort()).toEqual(
      [early.occurrenceId, inactive.occurrenceId].sort(),
    );
  } finally {
    database.close();
    await rm(dir, { recursive: true, force: true });
  }
});
