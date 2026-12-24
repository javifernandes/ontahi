import { hasOwn } from '../../value/object.js';
import type { AnyEntityDefinition } from '../entity/definition.js';
import { isDerivedFieldDefinition } from '../entity/field.js';
import { getEntityIdentityLocator } from '../entity/ref/identity.js';
import { isEntityRef, isEntityRefLocatorValue } from '../entity/ref/model.js';
import {
  hasRelationImage,
  selectionReferences,
  type SelectionExpression,
} from '../query/selection-ast.js';
import { resolveSelectionRelation } from '../query/selection-relations.js';

import type { GraphCommandSpec } from './command.js';

const isRowLocalEquality = (
  source: AnyEntityDefinition,
  expression: SelectionExpression,
): boolean => {
  if (expression.kind === 'and')
    return (
      expression.operands.length > 0 &&
      expression.operands.every(term => isRowLocalEquality(source, term))
    );
  if (expression.kind !== 'predicate' || expression.operator !== 'eq') return false;
  const field = source.fields[expression.fieldName];
  return Boolean(field && !isDerivedFieldDefinition(field));
};

/** Validate the bounded write shape before the provider can reach storage. */
export const resolveGraphUpdateAuthorization = (
  command: GraphCommandSpec,
  entities: readonly AnyEntityDefinition[],
) => {
  const guard = command.authorization;
  if (!guard || command.operation !== 'update') throw new TypeError('Expected a guarded update.');
  const { target, scope } = guard;
  const identity = getEntityIdentityLocator(command.root)?.locator.fields;
  if (
    !isEntityRef(target) ||
    target.entityName !== command.root.name ||
    !identity?.length ||
    Object.keys(target.locator).length !== identity.length ||
    !identity.every(field => isEntityRefLocatorValue(target.locator[field]))
  )
    throw new TypeError('Guarded updates require one canonical target Ref.');
  if (scope?.kind !== 'relation-image' || hasRelationImage(scope.source.expression))
    throw new TypeError('Guarded updates require a single relation image.');
  const source = resolveSelectionRelation(command.root, scope, entities);
  const relation = source.relations[scope.relationName];
  if (relation?.relationKind !== 'belongsTo' || !relation.sourceField || identity.length !== 1)
    throw new TypeError(
      'Guarded updates require a belongs-to relation to a single-field identity.',
    );
  if (!isRowLocalEquality(source, scope.source.expression))
    throw new TypeError(
      'Guarded updates require stored-field equality predicates on the membership row.',
    );
  if (
    !command.payload ||
    typeof command.payload !== 'object' ||
    Array.isArray(command.payload) ||
    identity.some(field => hasOwn(command.payload as object, field))
  )
    throw new TypeError('Guarded updates cannot change the target identity or policy join field.');
  return { target: selectionReferences([target]), scope };
};
