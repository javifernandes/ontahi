import { expect, it } from 'vitest';

import {
  isRecommendationContextVariant,
  recommendationContext,
  recommendationVariantCatalog,
  uqbarScheduleAt,
} from './uqbar-experiment.js';

it('adds only the selected scheduling signals to the same model context', () => {
  const now = '2026-12-07T16:00:00-03:00';
  const list = { id: 'list-uqbar', name: 'Preparar Uqbar' };
  const item = {
    id: 'demo',
    title: 'Ensayar la demo',
    completed: false,
    dependsOn: 'projector',
    availableFrom: '2026-12-07T15:00:00-03:00',
    availableUntil: '2026-12-07T18:00:00-03:00',
  };
  const base = recommendationContext.entries.base.build(list, [item], now);
  expect(base).toEqual({
    list,
    now,
    question: '¿Qué puedo hacer ahora?',
    items: [{ id: item.id, title: item.title, completed: false }],
  });
  const withDependencies = recommendationContext.entries.withDependencies.build(list, [item], now);
  expect(withDependencies).toEqual({
    ...base,
    items: [{ ...base.items[0], dependsOn: 'projector' }],
  });
  expect(recommendationContext.entries.withAvailability.build(list, [item], now)).toEqual({
    ...base,
    items: [
      {
        ...withDependencies.items[0],
        availability: { from: item.availableFrom, until: item.availableUntil },
      },
    ],
  });
});

it('builds live windows relative to the confirmation time', () => {
  const [future, , current] = uqbarScheduleAt(new Date('2026-12-07T19:00:00Z'));
  expect(future).toEqual({
    availableFrom: '2026-12-08T13:00:00.000Z',
    availableUntil: '2026-12-08T15:00:00.000Z',
  });
  expect(current).toEqual({
    availableFrom: '2026-12-07T18:00:00.000Z',
    availableUntil: '2026-12-07T21:00:00.000Z',
  });
});

it('discovers only declared variants and rejects unknown ids', () => {
  expect(recommendationVariantCatalog.defaultVariant).toBe('base');
  expect(recommendationVariantCatalog.options.map(option => option.id)).toEqual([
    'base',
    'withDependencies',
    'withAvailability',
  ]);
  expect(isRecommendationContextVariant('withAvailability')).toBe(true);
  expect(isRecommendationContextVariant('constructor')).toBe(false);
});
