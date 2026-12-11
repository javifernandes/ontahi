import { Effect } from 'effect';
import { expect, expectTypeOf, it } from 'vitest';

import { createEntityRef, entity, field, graphSchema } from '../../data-graph/index.js';

import { materializeExistingOperationRefs } from './ref.js';

it('types materialized participants from the authored schema', async () => {
  const Note = entity('MaterializedNote', { id: field.id(), text: field.string() });
  const ref = createEntityRef(Note, { id: 'one' });
  const schema = graphSchema.object({
    note: graphSchema.existingRef(Note),
    optional: graphSchema.optional(graphSchema.existingRef(Note)),
    text: field.string(),
  });
  const value = await Effect.runPromise(
    materializeExistingOperationRefs(
      schema,
      { note: ref, text: 'input' },
      () => () => Effect.succeed({ id: 'one', text: 'stored' }),
    ),
  );
  expectTypeOf(value.note.text).toEqualTypeOf<string>();
  expectTypeOf(value.note.ref.entityName).toEqualTypeOf<'MaterializedNote'>();
  expectTypeOf(value.optional?.text).toEqualTypeOf<string | undefined>();
  expectTypeOf(value.text).toEqualTypeOf<string>();
  expect(value.note.ref).toEqual(ref);
  expect(value.note.text).toBe('stored');
});
