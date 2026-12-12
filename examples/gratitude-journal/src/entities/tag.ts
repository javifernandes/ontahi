import {
  createEntityRef,
  entity,
  field,
  graphSchema,
  mutateEntity,
  query,
  relationshipSet,
  Selection,
  type DataGraphRuntime,
  type EntityMutationCommandExecutionRuntime,
  type ManyToManyRelationshipCommandExecutionRuntime,
} from '@ontahi/core';
import { defineOperation, failOperation } from '@ontahi/core/runtime/operation-host';
import { Effect } from 'effect';

import { Gratitude } from './gratitude.js';

export const Tag = entity('Tag', {
  id: field.id(),
  label: field.string(),
  normalizedLabel: field.string(),
}).manyToMany('gratitudes', Gratitude);

const tagMembership = Tag.view('TagMembership', {
  id: true,
  label: true,
  gratitudes: { id: true },
});

export const tagsWithGratitudes = () =>
  query(Tag)
    .orderBy(tag => tag.label.asc())
    .as(tagMembership);

export const gratitudesTagged = (date: string, tagId: string) =>
  Selection.where(Tag, tag => tag.id.eq(tagId))
    .through('gratitudes')
    .and(item => item.date.eq(date))
    .toQuery()
    .orderBy(item => item.position.asc());

export const tagInputs = {
  add: graphSchema.object({
    gratitude: graphSchema.existingRef(Gratitude),
    label: field.string(),
  }),
  remove: graphSchema.object({
    gratitude: graphSchema.existingRef(Gratitude),
    tag: graphSchema.existingRef(Tag),
  }),
};

export const tagOperations = (
  graph: DataGraphRuntime<unknown> &
    EntityMutationCommandExecutionRuntime<unknown> &
    ManyToManyRelationshipCommandExecutionRuntime<unknown>,
) => ({
  add: defineOperation({
    input: tagInputs.add,
    run: ({ gratitude, label }) =>
      Effect.gen(function* () {
        const name = label.normalize('NFKC').trim().replace(/\s+/g, ' ');
        if (!name || name.length > 40)
          return yield* failOperation(
            'invalid_tag',
            'Ingresá una etiqueta de entre 1 y 40 caracteres.',
          );
        const normalizedLabel = name.toLocaleLowerCase('es');
        const existing = yield* graph.get(
          query(Tag).where(tag => tag.normalizedLabel.eq(normalizedLabel)),
          undefined,
        );
        const id = existing?.id ?? globalThis.crypto.randomUUID();
        if (!existing)
          yield* graph.runEntityMutationCommand(
            mutateEntity(Tag).create({ id, label: name, normalizedLabel }),
          );
        const result = yield* graph.runManyToManyRelationshipCommand(
          relationshipSet(Tag, 'gratitudes', createEntityRef(Tag, { id })).add(gratitude.ref),
        );
        if (result.status !== 'applied')
          return yield* failOperation('tag_link_failed', 'No se pudo vincular la etiqueta.');
      }),
  }),
  remove: defineOperation({
    input: tagInputs.remove,
    run: ({ gratitude, tag }) =>
      Effect.gen(function* () {
        const result = yield* graph.runManyToManyRelationshipCommand(
          relationshipSet(Tag, 'gratitudes', tag.ref).remove(gratitude.ref),
        );
        if (result.status !== 'applied')
          return yield* failOperation('tag_unlink_failed', 'No se pudo quitar la etiqueta.');
      }),
  }),
});
