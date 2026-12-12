import {
  entity,
  field,
  graphSchema,
  mutateEntity,
  query,
  type DataGraphRuntime,
  type EntityMutationCommandExecutionRuntime,
} from '@ontahi/core';
import { defineOperation, failOperation } from '@ontahi/core/runtime/operation-host';
import { Effect } from 'effect';

export const JournalEntry = entity('JournalEntry', {
  id: field.id(),
  date: field.string(),
  gratitudes: field.json<string[]>(),
});

const mutation = mutateEntity(JournalEntry);
export const entryOn = (date: string) => query(JournalEntry).where(row => row.id.eq(date));

const validate = (text: string) =>
  text.trim()
    ? Effect.succeed(text.trim())
    : failOperation('blank_gratitude', 'Gratitude cannot be blank');

export const journalOperationInputs = {
  writeEntry: graphSchema.object({ date: field.string(), text: field.string() }),
  appendGratitude: graphSchema.object({
    entry: graphSchema.existingRef(JournalEntry),
    text: field.string(),
  }),
};

export const journalOperations = (
  graph: DataGraphRuntime<unknown> & EntityMutationCommandExecutionRuntime<unknown>,
) => ({
  writeEntry: defineOperation({
    input: journalOperationInputs.writeEntry,
    run: ({ date, text }) =>
      Effect.gen(function* () {
        const gratitude = yield* validate(text);
        if (yield* graph.get(entryOn(date), undefined))
          return yield* failOperation(
            'entry_already_exists',
            'An entry already exists for this date',
          );
        yield* graph.runEntityMutationCommand(
          mutation.create({ id: date, date, gratitudes: [gratitude] }),
        );
        return { id: date };
      }),
  }),
  appendGratitude: defineOperation({
    input: journalOperationInputs.appendGratitude,
    run: ({ entry, text }) =>
      Effect.gen(function* () {
        const gratitude = yield* validate(text);
        yield* graph.runEntityMutationCommand(
          mutation.update(entry.ref, {
            gratitudes: [...entry.gratitudes, gratitude],
          }),
        );
        return { id: entry.id };
      }),
  }),
});
