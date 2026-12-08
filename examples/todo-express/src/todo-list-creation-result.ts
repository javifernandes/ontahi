import { isRecord } from '@ontahi/core/value/object';

export const isTodoListCreationResult = (
  value: unknown,
): value is { listId: string; created: number } =>
  isRecord(value) &&
  typeof value.listId === 'string' &&
  value.listId.length > 0 &&
  typeof value.created === 'number' &&
  Number.isSafeInteger(value.created) &&
  value.created > 0;
