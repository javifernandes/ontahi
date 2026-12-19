import { randomUUID } from 'node:crypto';

import {
  normalizeDurableEventDeliverySettlement,
  type DurableEventDeliveryCapability,
  type DurableEventDeliverySettlement,
  type EventDeliveryClaim,
  type EventRuntime,
} from '@ontahi/core/runtime/server';
import { cloneJson, stringifyCanonicalJson } from '@ontahi/core/value/json';
import { inspectSqlEventDeliveries } from '@ontahi/sql/events';

import { SqliteSavepointRollbackError, transact } from '../transaction.js';

import { initializeEventSchema, type SqliteEventDatabase } from './database.js';

const requireIdentity = (value: string, label: string) => {
  if (!value.trim()) throw new TypeError(`${label} must be a non-empty string.`);
};

const requireVersion = (version: number) => {
  if (!Number.isSafeInteger(version) || version < 1)
    throw new TypeError('Durable Event version must be a positive integer.');
};

const correlationJson = (
  correlation: Parameters<DurableEventDeliveryCapability['register']>[0]['correlation'],
) => stringifyCanonicalJson(cloneJson(correlation ?? {}));

const createEventRuntime = (
  database: SqliteEventDatabase,
  transaction: <T>(work: () => T) => T | Promise<T>,
  read: <T>(work: () => T) => T | Promise<T> = work => work(),
): EventRuntime => {
  const insertOccurrence = database.prepare(`
    INSERT INTO ontahi_event_occurrences (id, event_id, version, correlation, occurrence)
    VALUES (?, ?, ?, ?, ?)`);
  const matchDeliveries = (scope: 'occurred.id' | 'subscription.id') =>
    database.prepare(`
      INSERT INTO ontahi_event_deliveries
        (id, subscription_id, occurrence_sequence, created_at, available_at)
      SELECT lower(hex(randomblob(16))), subscription.id, occurred.sequence, ?, ?
      FROM ontahi_event_occurrences AS occurred
      JOIN ontahi_event_subscriptions AS subscription
        ON subscription.event_id = occurred.event_id AND subscription.version = occurred.version
      WHERE subscription.active = 1 AND ${scope} = ?
        AND NOT EXISTS (
          SELECT 1 FROM json_each(subscription.correlation) AS required
          WHERE NOT EXISTS (
            SELECT 1 FROM json_each(occurred.correlation) AS actual
            WHERE actual.key = required.key AND actual.type = required.type
              AND actual.value IS required.value
          )
        )
      ON CONFLICT (subscription_id, occurrence_sequence) DO NOTHING`);
  const matchOccurrence = matchDeliveries('occurred.id');
  const matchSubscription = matchDeliveries('subscription.id');
  const insertSubscription = database.prepare(`
    INSERT INTO ontahi_event_subscriptions (id, event_id, version, correlation)
    VALUES (?, ?, ?, ?)`);
  const findSubscription = database.prepare(`
    SELECT event_id, version, correlation, active FROM ontahi_event_subscriptions WHERE id = ?
  `);
  const activateSubscription = database.prepare(`
    UPDATE ontahi_event_subscriptions SET active = 1 WHERE id = ?`);
  const deactivateSubscription = database.prepare(`
    UPDATE ontahi_event_subscriptions SET active = 0 WHERE id = ?`);
  const findCandidate = database.prepare(`
    SELECT delivery.id, delivery.attempt, occurred.occurrence
    FROM ontahi_event_deliveries AS delivery
    JOIN ontahi_event_occurrences AS occurred ON occurred.sequence = delivery.occurrence_sequence
    WHERE delivery.subscription_id = ?
      AND EXISTS (SELECT 1 FROM ontahi_event_subscriptions WHERE id = delivery.subscription_id AND active = 1)
      AND ((delivery.state = 'pending' AND delivery.available_at <= ?)
        OR (delivery.state = 'claimed' AND delivery.lease_expires_at <= ?))
    ORDER BY delivery.occurrence_sequence
    LIMIT 1`);
  const claimCandidate = database.prepare(`
    UPDATE ontahi_event_deliveries
    SET state = 'claimed', claim_id = ?, consumer_id = ?, lease_expires_at = ?, attempt = attempt + 1
    WHERE id = ?`);
  const settleClaim = database.prepare(`
    UPDATE ontahi_event_deliveries
    SET state = ?, available_at = ?, acknowledged_at = ?, failed_at = ?, failure_reason = ?,
        claim_id = NULL, consumer_id = NULL, lease_expires_at = NULL
    WHERE id = ? AND subscription_id = ? AND state = 'claimed' AND claim_id = ?
      AND consumer_id = ? AND lease_expires_at > ?`);

  const settle = async (claim: EventDeliveryClaim, outcome: DurableEventDeliverySettlement) => {
    const {
      state,
      retryAfterMs = 0,
      failureReason = null,
    } = normalizeDurableEventDeliverySettlement(outcome);
    await transaction(() => {
      const now = Date.now();
      const result = settleClaim.run(
        state,
        now + retryAfterMs,
        state === 'acknowledged' ? now : null,
        state === 'failed' ? now : null,
        failureReason,
        claim.delivery.deliveryId,
        claim.delivery.subscriptionId,
        claim.claimId,
        claim.consumerId,
        now,
      );
      if (Number(result.changes) !== 1)
        throw new Error(`Durable Event claim ${claim.claimId} is stale or already settled.`);
    });
  };

  return {
    capabilities: {
      liveSubscription: false,
      retention: true,
      replay: false,
      durableAcceptance: true,
      durableDelivery: true,
      deliveryInspection: true,
      acknowledgement: true,
      ordering: 'subscription',
      deduplication: false,
      atomicPublication: false,
      overflowBehavior: 'spill',
    },
    accept: async emission =>
      transaction(() => {
        const now = Date.now();
        const { eventId, eventVersion, payload, causation, correlation } = emission;
        requireIdentity(eventId, 'Durable Event id');
        requireVersion(eventVersion);
        const occurrence = cloneJson({
          kind: 'event-occurrence' as const,
          occurrenceId: randomUUID(),
          eventId,
          eventVersion,
          occurredAt: new Date(now).toISOString(),
          payload,
          ...(causation === undefined ? {} : { causation }),
          ...(correlation === undefined ? {} : { correlation }),
        });
        insertOccurrence.run(
          occurrence.occurrenceId,
          eventId,
          eventVersion,
          correlationJson(correlation),
          JSON.stringify(occurrence),
        );
        matchOccurrence.run(now, now, occurrence.occurrenceId);
        return occurrence;
      }),
    subscribe: () => {
      throw new Error('SQLite Event Runtime supports durable delivery through polling.');
    },
    durableDelivery: {
      register: async subscription => {
        const { id, eventId, eventVersion } = subscription;
        requireIdentity(id, 'Durable Event subscription id');
        requireIdentity(eventId, 'Durable Event id');
        requireVersion(eventVersion);
        const correlation = correlationJson(subscription.correlation);
        await transaction(() => {
          const existing = findSubscription.get(id) as
            | { event_id: string; version: number; correlation: string; active: number }
            | undefined;
          if (existing) {
            if (
              existing.event_id !== eventId ||
              existing.version !== eventVersion ||
              existing.correlation !== correlation
            )
              throw new TypeError(
                `Durable Event subscription ${id} is already registered differently.`,
              );
            if (existing.active === 1) return;
            activateSubscription.run(id);
          } else {
            insertSubscription.run(id, eventId, eventVersion, correlation);
          }
          const now = Date.now();
          matchSubscription.run(now, now, id);
        });
      },
      claim: async (subscriptionId, { consumerId, leaseMs }) => {
        requireIdentity(subscriptionId, 'Durable Event subscription id');
        requireIdentity(consumerId, 'Durable Event consumer id');
        if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0)
          throw new TypeError('Durable Event claim lease must be a positive safe integer.');
        return transaction(() => {
          const now = Date.now();
          const candidate = findCandidate.get(subscriptionId, now, now) as
            | { id: string; attempt: number; occurrence: string }
            | undefined;
          if (!candidate) return undefined;
          const claimId = randomUUID();
          const expires = now + leaseMs;
          claimCandidate.run(claimId, consumerId, expires, candidate.id);
          return {
            claimId,
            consumerId,
            leaseExpiresAt: new Date(expires).toISOString(),
            delivery: {
              kind: 'event-delivery',
              deliveryId: candidate.id,
              subscriptionId,
              attempt: candidate.attempt + 1,
              occurrence: JSON.parse(candidate.occurrence),
            },
          };
        });
      },
      acknowledge: claim => settle(claim, { kind: 'acknowledged' }),
      release: claim => settle(claim, { kind: 'pending' }),
      retryAfter: (claim, retryAfterMs) => settle(claim, { kind: 'pending', retryAfterMs }),
      fail: (claim, { reason }) => settle(claim, { kind: 'failed', reason }),
      cancel: async subscriptionId => {
        requireIdentity(subscriptionId, 'Durable Event subscription id');
        await transaction(() => deactivateSubscription.run(subscriptionId));
      },
    },
    deliveryInspection: {
      inspect: async (subscriptionId, query) =>
        inspectSqlEventDeliveries({
          query,
          provider: 'SQLite',
          timestamp: value => new Date(Number(value)).toISOString(),
          loadRows: async ({ states, limit }) =>
            read(() => {
              const stateFilter = states ? JSON.stringify(states) : null;
              return database
                .prepare(`
              SELECT delivery.id AS delivery_id, subscription_id, occurred.id AS occurrence_id,
                     event_id, version AS event_version, state, attempt, created_at, available_at,
                     lease_expires_at, acknowledged_at, failed_at, failure_reason
              FROM ontahi_event_deliveries AS delivery
              JOIN ontahi_event_occurrences AS occurred ON occurred.sequence = occurrence_sequence
              WHERE subscription_id = ?
                AND (? IS NULL OR state IN (SELECT value FROM json_each(?)))
              ORDER BY created_at DESC, delivery_id DESC LIMIT ?`)
                .all(subscriptionId, stateFilter, stateFilter, limit) as Record<string, unknown>[];
            }),
        }),
    },
  };
};

export const createSqliteEventRuntime = ({
  database,
  serialize = work => work(),
}: {
  readonly database: SqliteEventDatabase;
  readonly serialize?: <T>(work: () => T) => T | Promise<T>;
}): EventRuntime => {
  initializeEventSchema(database);
  return createEventRuntime(database, work => serialize(() => transact(database, work)), serialize);
};

/** Uses the SQLite Graph transaction already holding this connection. */
export const createSqliteTaskWorkerEventRuntime = (database: SqliteEventDatabase): EventRuntime =>
  createEventRuntime(database, work => {
    database.exec('SAVEPOINT ontahi_event');
    try {
      const result = work();
      database.exec('RELEASE SAVEPOINT ontahi_event');
      return result;
    } catch (cause) {
      try {
        database.exec('ROLLBACK TO SAVEPOINT ontahi_event');
        database.exec('RELEASE SAVEPOINT ontahi_event');
      } catch (rollback) {
        throw new SqliteSavepointRollbackError(cause, rollback);
      }
      throw cause;
    }
  });
