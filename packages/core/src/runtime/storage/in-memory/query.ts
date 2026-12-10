import { lowerEntityReferenceSelection } from '../../../data-graph/reference-field.js';
import {
  lowerSelectionReferences,
  selectionAnd,
  type SelectionExpression,
  type SelectionPredicate,
} from '../../../model/query/selection-ast.js';
import { isJsonValue, stringifyCanonicalJson } from '../../../value/json.js';

type OrderSpec = {
  kind: 'order';
  fieldName: string;
  direction: 'asc' | 'desc';
};

const comparePredicateValues = (left: unknown, right: unknown) => {
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }

  return String(left).localeCompare(String(right));
};

const matchesSelectionPredicate = (
  row: Record<string, unknown>,
  predicate: SelectionPredicate,
): boolean => {
  if (predicate.operator === 'eq') {
    const value = row[predicate.fieldName];
    const expected = predicate.value;
    return (
      value === expected ||
      (expected !== null &&
        typeof expected === 'object' &&
        value !== null &&
        typeof value === 'object' &&
        isJsonValue(value) &&
        isJsonValue(expected) &&
        stringifyCanonicalJson(value) === stringifyCanonicalJson(expected))
    );
  }

  if (predicate.operator === 'in') {
    return predicate.values.includes(row[predicate.fieldName]);
  }

  if (predicate.operator === 'lte') {
    const rowValue = row[predicate.fieldName];
    return rowValue != null && comparePredicateValues(rowValue, predicate.value) <= 0;
  }

  if (predicate.operator === 'lt') {
    const rowValue = row[predicate.fieldName];
    return rowValue != null && comparePredicateValues(rowValue, predicate.value) < 0;
  }

  if (predicate.operator === 'gte') {
    const rowValue = row[predicate.fieldName];
    return rowValue != null && comparePredicateValues(rowValue, predicate.value) >= 0;
  }

  if (predicate.operator === 'gt') {
    const rowValue = row[predicate.fieldName];
    return rowValue != null && comparePredicateValues(rowValue, predicate.value) > 0;
  }

  return row[predicate.fieldName] == null;
};

export const matchesSelectionExpression = (
  row: Record<string, unknown>,
  expression: SelectionExpression,
): boolean => {
  if (expression.kind === 'relation-image')
    throw new TypeError(
      'Row-only evaluation does not support relation-image Selections; use the graph read runtime.',
    );
  if (expression.kind === 'references') {
    return matchesSelectionExpression(row, lowerSelectionReferences(expression));
  }

  if (expression.kind === 'predicate') {
    return matchesSelectionPredicate(row, expression);
  }

  if (expression.kind === 'all') {
    return true;
  }

  if (expression.kind === 'none') {
    return false;
  }

  if (expression.kind === 'and') {
    return expression.operands.every(operand => matchesSelectionExpression(row, operand));
  }

  if (expression.kind === 'or') {
    return expression.operands.some(operand => matchesSelectionExpression(row, operand));
  }

  return !matchesSelectionExpression(row, expression.operand);
};

export const applySelectionExpression = (
  rows: ReadonlyArray<Record<string, unknown>>,
  expression: SelectionExpression,
) => rows.filter(row => matchesSelectionExpression(row, expression));

export const applyEntitySelectionExpression = (
  entity: import('../../../model/entity/definition.js').AnyEntityDefinition,
  rows: ReadonlyArray<Record<string, unknown>>,
  expression: SelectionExpression,
) =>
  applySelectionExpression(
    rows,
    lowerEntityReferenceSelection(entity, lowerSelectionReferences(expression)),
  );

export const applyPredicates = (
  rows: ReadonlyArray<Record<string, unknown>>,
  predicates: readonly SelectionPredicate[],
) => applySelectionExpression(rows, selectionAnd(...predicates));

export const applyOrder = (
  rows: ReadonlyArray<Record<string, unknown>>,
  orderBy: readonly OrderSpec[],
) => {
  if (orderBy.length === 0) {
    return [...rows];
  }

  return [...rows].sort((left, right) => {
    for (const order of orderBy) {
      const leftValue = left[order.fieldName];
      const rightValue = right[order.fieldName];

      if (leftValue === rightValue) {
        continue;
      }

      const comparison =
        leftValue == null ? -1 : rightValue == null ? 1 : leftValue < rightValue ? -1 : 1;

      return order.direction === 'asc' ? comparison : comparison * -1;
    }

    return 0;
  });
};
