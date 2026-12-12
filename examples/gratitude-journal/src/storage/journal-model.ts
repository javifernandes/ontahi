import { mapRelation } from '@ontahi/core';

import { Gratitude } from '../entities/gratitude.js';
import { Tag } from '../entities/tag.js';

export const journalEntities = [{ definition: Gratitude }, { definition: Tag }];

// Both runtimes use the same Relation declaration; SQLite binds its physical join explicitly.
mapRelation(Tag, 'gratitudes', {
  type: 'many-to-many',
  from: 'tags.id',
  to: 'gratitudes.id',
  through: { table: 'gratitude_tags', fromColumn: 'tag_id', toColumn: 'gratitude_id' },
});
