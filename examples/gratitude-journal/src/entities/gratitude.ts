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

export const Gratitude = entity('Gratitude', {
  id: field.id(),
  date: field.string(),
  position: field.number(),
  text: field.string(),
});

export const gratitudesOn = (date: string) =>
  query(Gratitude)
    .where(item => item.date.eq(date))
    .orderBy(item => item.position.asc());

export const gratitudeInputs = {
  write: graphSchema.object({ date: field.string(), text: field.string() }),
};

export const gratitudeOperations = (
  graph: DataGraphRuntime<unknown> & EntityMutationCommandExecutionRuntime<unknown>,
) => ({
  write: defineOperation({
    input: gratitudeInputs.write,
    run: ({ date, text }) =>
      Effect.gen(function* () {
        const trimmed = text.trim();
        if (!trimmed) return yield* failOperation('blank_gratitude', 'Gratitude cannot be blank');
        const last = yield* graph.get(
          query(Gratitude)
            .where(item => item.date.eq(date))
            .orderBy(item => item.position.desc()),
          undefined,
        );
        const id = globalThis.crypto.randomUUID();
        yield* graph.runEntityMutationCommand(
          mutateEntity(Gratitude).create({
            id,
            date,
            position: (last?.position ?? 0) + 1,
            text: trimmed,
          }),
        );
        return { id };
      }),
  }),
});
