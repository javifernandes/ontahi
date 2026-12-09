import { field, graphSchema } from '@ontahi/core';
import { hasOwn } from '@ontahi/core/value/object';

export { uqbarScheduleAt } from './uqbar-schedule.js';

export const NextActionRecommendation = graphSchema.object({
  itemId: field.id(),
  reason: field.nonEmptyString({ trim: true }),
});

export const NextActionExperimentResult = graphSchema.object({
  context: graphSchema.json(),
  contextVariant: graphSchema.object({
    id: field.nonEmptyString(),
    source: field.nonEmptyString(),
  }),
  recommendation: NextActionRecommendation,
  title: field.nonEmptyString({ trim: true }),
});

export const nextActionInstructions =
  'Recommend exactly one existing unfinished task to do at the reference time. Consider the supplied dependencies and availability windows when present. If a prerequisite is unfinished or the reference time is outside a supplied window, that task is not actionable. Use the question to prioritize actionable tasks. When the most relevant task has an actionable prerequisite, favor that prerequisite. A missing constraint means it was not supplied. Return the item id and a short reason in Spanish.';

const nextActionContext = (
  list: { id: string; name: string },
  items: readonly {
    id: string;
    title: string;
    completed: boolean;
    dependsOn?: string | undefined;
    availableFrom?: string | undefined;
    availableUntil?: string | undefined;
  }[],
  signals: { dependencies: boolean; availability: boolean; now: string; question: string },
) => ({
  question: signals.question,
  now: signals.now,
  list,
  items: [...items]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(item => ({
      id: item.id,
      title: item.title,
      completed: item.completed,
      ...(signals.dependencies && item.dependsOn ? { dependsOn: item.dependsOn } : {}),
      ...(signals.availability && item.availableFrom && item.availableUntil
        ? { availability: { from: item.availableFrom, until: item.availableUntil } }
        : {}),
    })),
});

const variants = <const TEntries extends Record<string, { label: string; build: unknown }>>(
  entries: TEntries,
  defaultVariant: keyof TEntries & string,
) => ({ entries, defaultVariant });

type ContextArgs = Parameters<typeof nextActionContext>;
const assembleContext =
  (dependencies: boolean, availability: boolean) =>
  (
    list: ContextArgs[0],
    items: ContextArgs[1],
    now: string,
    question = '¿Qué puedo hacer ahora?',
  ) =>
    nextActionContext(list, items, { dependencies, availability, now, question });

export const recommendationContext = variants(
  {
    base: { label: 'Base', build: assembleContext(false, false) },
    withDependencies: { label: 'Dependencias', build: assembleContext(true, false) },
    withAvailability: {
      label: 'Dependencias y disponibilidad',
      build: assembleContext(true, true),
    },
  },
  'base',
);

export const isRecommendationContextVariant = (
  value: unknown,
): value is keyof typeof recommendationContext.entries =>
  typeof value === 'string' && hasOwn(recommendationContext.entries, value);

export const recommendationVariantCatalog = {
  operationId: 'TodoList.recommendNextAction',
  defaultVariant: recommendationContext.defaultVariant,
  options: Object.entries(recommendationContext.entries).map(([id, { label }]) => ({ id, label })),
};
