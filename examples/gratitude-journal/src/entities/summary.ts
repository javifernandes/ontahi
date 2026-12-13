import {
  entity,
  field,
  graphSchema,
  mutateEntity,
  query,
  type DataGraphRuntime,
  type EntityMutationCommandExecutionRuntime,
} from '@ontahi/core';
import { defineOperation } from '@ontahi/core/runtime/operation-host';
import { Effect } from 'effect';

export const JournalSummary = entity('JournalSummary', {
  id: field.id(),
  date: field.string(),
  entryCount: field.number(),
});

export const journalSummariesOn = (date: string) =>
  query(JournalSummary).where(summary => summary.date.eq(date));

export const summaryOperations = (
  graph: DataGraphRuntime<unknown> & EntityMutationCommandExecutionRuntime<unknown>,
) => ({
  publish: defineOperation({
    input: graphSchema.object({ id: field.id(), date: field.string(), entryCount: field.number() }),
    run: input =>
      Effect.gen(function* () {
        const existing = yield* graph.get(
          query(JournalSummary).where(summary => summary.id.eq(input.id)),
          undefined,
        );
        if (!existing)
          yield* graph.runEntityMutationCommand(mutateEntity(JournalSummary).create(input));
        return { id: input.id };
      }),
  }),
});
