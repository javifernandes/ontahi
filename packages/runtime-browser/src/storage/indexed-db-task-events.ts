import {
  entity,
  field,
  mutateEntity,
  query,
  selection,
  type DataGraphExecutionRuntime,
  type EntityMutationCommandExecutionRuntime,
} from '@ontahi/core';
import {
  eventWaitMatchesOccurrence,
  taskEventWaitSubscriptionId,
  validateEventEmission,
  type AnyEventDeclaration,
  type DurableEventSubscription,
  type EventDeliveryClaim,
  type EventEmission,
  type EventOccurrence,
  type TaskEventWaitDelivery,
  type TaskRunIdentity,
} from '@ontahi/core/runtime/operation-host';
import { Effect, Schedule } from 'effect';

import {
  IndexedDbGraphConflict,
  type createIndexedDbEntityGraph,
} from './indexed-db-entity-graph.js';

const Occurrence = entity('OntahiTaskEventOccurrence', {
  id: field.id(),
  sequence: field.number(),
  eventId: field.string(),
  eventVersion: field.number(),
  data: field.json<EventOccurrence>(),
});

const Consumption = entity('OntahiTaskEventConsumption', {
  id: field.id(),
  occurrenceId: field.string(),
  subscriptionId: field.string(),
  consumedAt: field.datetime(),
});

const occurrences = mutateEntity(Occurrence);
const consumptions = mutateEntity(Consumption);
const consumptionId = (subscriptionId: string, occurrenceId: string) =>
  JSON.stringify([subscriptionId, occurrenceId]);
const readConsumption = (subscriptionId: string, occurrenceId: string) =>
  query(Consumption).where(row => row.id.eq(consumptionId(subscriptionId, occurrenceId)));
type Graph = DataGraphExecutionRuntime<Error> & EntityMutationCommandExecutionRuntime<Error>;

export const createIndexedDbTaskEvents = (
  storage: ReturnType<typeof createIndexedDbEntityGraph>,
  declarations: ReadonlyMap<string, AnyEventDeclaration>,
  now: () => number,
) => ({
  entities: [Occurrence, Consumption],
  retain: (emission: EventEmission) =>
    storage
      .createRuntime()
      .transaction(graph =>
        Effect.gen(function* () {
          const valid = yield* Effect.try({
            try: () => validateEventEmission(declarations, emission),
            catch: cause => new Error(String(cause)),
          });
          const latest = yield* graph.get(
            query(Occurrence).orderBy(row => row.sequence.desc()),
            undefined,
          );
          const occurrence: EventOccurrence = {
            ...valid,
            kind: 'event-occurrence',
            occurrenceId: crypto.randomUUID(),
            occurredAt: new Date(now()).toISOString(),
          };
          yield* graph.runEntityMutationCommand(
            occurrences.create({
              id: occurrence.occurrenceId,
              sequence: (latest?.sequence ?? 0) + 1,
              eventId: occurrence.eventId,
              eventVersion: occurrence.eventVersion,
              data: occurrence,
            }),
          );
          return occurrence;
        }),
      )
      .pipe(
        Effect.retry({
          schedule: Schedule.spaced(5).pipe(Schedule.intersect(Schedule.recurs(8))),
          while: error => error instanceof IndexedDbGraphConflict,
        }),
      ),
  consumption: (ref: TaskRunIdentity, waitId: string, occurrenceId: string) =>
    storage
      .createRuntime()
      .get(readConsumption(taskEventWaitSubscriptionId(ref, waitId), occurrenceId), undefined),
  delivery: (graph: Graph): TaskEventWaitDelivery => {
    // The Task checkpoint is the subscription. Claims are local to this transaction.
    let subscription: DurableEventSubscription | undefined;
    let active: EventDeliveryClaim | undefined;
    const discard = () => {
      active = undefined;
      return Promise.resolve();
    };
    return {
      register: async value => {
        subscription = value;
      },
      claim: async (subscriptionId, { consumerId, leaseMs }) => {
        const registered = subscription;
        if (registered?.id !== subscriptionId) return undefined;
        active = await Effect.runPromise(
          Effect.gen(function* () {
            const matches = yield* graph.run(
              query(Occurrence)
                .where(
                  selection(Occurrence, row => row.eventId.eq(registered.eventId)).and(row =>
                    row.eventVersion.eq(registered.eventVersion),
                  ),
                )
                .orderBy(row => row.sequence.asc()),
              undefined,
            );
            for (const { data } of matches) {
              if (!eventWaitMatchesOccurrence(registered, data)) continue;
              if (yield* graph.get(readConsumption(subscriptionId, data.occurrenceId), undefined))
                continue;
              const claim: EventDeliveryClaim = {
                claimId: crypto.randomUUID(),
                consumerId,
                leaseExpiresAt: new Date(now() + leaseMs).toISOString(),
                delivery: {
                  kind: 'event-delivery',
                  deliveryId: consumptionId(subscriptionId, data.occurrenceId),
                  subscriptionId,
                  attempt: 1,
                  occurrence: data,
                },
              };
              return claim;
            }
            return undefined;
          }),
        );
        return active;
      },
      acknowledge: async claim => {
        if (active !== claim) throw new Error('The retained Event claim is no longer active.');
        const { deliveryId, subscriptionId, occurrence } = claim.delivery;
        await Effect.runPromise(
          graph.runEntityMutationCommand(
            consumptions.create({
              id: deliveryId,
              occurrenceId: occurrence.occurrenceId,
              subscriptionId,
              consumedAt: new Date(now()).toISOString(),
            }),
          ),
        );
        active = undefined;
      },
      release: discard,
      cancel: discard,
    };
  },
});
