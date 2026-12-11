import { Effect } from 'effect';

import {
  createEntityRef,
  createInMemoryDataGraphRuntime,
  entity,
  field,
  graphSchema,
  mutateEntity,
  query,
} from '@ontahi/core';
import {
  failOperation,
  defineDomainOperationImplementation,
  type UnitOfWork,
} from '@ontahi/core/runtime/operation-host';

export const JournalEntry = entity('JournalEntry', {
  id: field.id(),
  date: field.string(),
  gratitudes: field.json<string[]>(),
});

const mutation = mutateEntity(JournalEntry);

const validate = (text: string) =>
  text.trim()
    ? Effect.succeed(text.trim())
    : failOperation('blank_gratitude', 'Gratitude cannot be blank');

type Declaration = ReturnType<typeof defineDomainOperationImplementation>;
export type InvokeJournalOperation = (
  name: string,
  operation: Declaration,
  input: object,
) => Effect.Effect<unknown, unknown>;

export const createJournal = (
  date: string,
  current: Effect.Effect<UnitOfWork>,
  invoke: InvokeJournalOperation,
  graph = createInMemoryDataGraphRuntime({
    dataset: { JournalEntry: [] },
    entities: [JournalEntry],
  }),
) => {
  const ref = createEntityRef(JournalEntry, { id: date });
  let lookups = 0;
  const existingEntry = graphSchema.existingRef(JournalEntry).resolveWith(entryRef =>
    Effect.suspend(() => {
      lookups += 1;
      return graph.get(
        query(JournalEntry).where(row => row.id.eq(entryRef.locator.id as string)),
        undefined,
      );
    }),
  );
  type Entry = { id: string; date: string; gratitudes: string[]; ref: typeof ref };
  const inspect = defineDomainOperationImplementation({
    input: graphSchema.object({ entry: existingEntry }),
    run: ({ entry }: { entry: Entry }) => Effect.succeed({ gratitudes: entry.gratitudes }),
  });
  const write = defineDomainOperationImplementation({
    input: graphSchema.object({ text: field.string() }),
    run: ({ text }: { text: string }) =>
      Effect.gen(function* () {
        const gratitude = yield* validate(text);
        yield* graph.runEntityMutationCommand(
          mutation.create({ id: date, date, gratitudes: [gratitude] }),
        );
        return { id: date };
      }),
  });
  const append = defineDomainOperationImplementation({
    input: graphSchema.object({ entry: existingEntry, text: field.string() }),
    run: ({ entry, text }: { entry: Entry; text: string }) =>
      Effect.gen(function* () {
        const gratitude = yield* validate(text);
        const scope = yield* current;
        yield* invoke('inspect', inspect, { entry: entry.ref });
        const command = mutation.update(entry.ref, {
          gratitudes: [...entry.gratitudes, gratitude],
        });
        yield* graph.runEntityMutationCommand(command);
        scope.mutations.declare(command);
        scope.refs.invalidate(entry.ref);
        return { mutations: scope.mutations.snapshot().mutations.length };
      }),
  });

  return {
    write,
    append,
    inspect,
    ref,
    graph,
    read: () =>
      graph.get(
        query(JournalEntry).where(row => row.id.eq(date)),
        undefined,
      ),
    getLookups: () => lookups,
  };
};
