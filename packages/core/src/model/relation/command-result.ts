import { isRecord } from '../../value/object.js';
import { isEntityRef } from '../entity/ref/model.js';

import type {
  CanonicalManyToManyRelationIdentity,
  CanonicalRelationIdentity,
  ManyToManyRelationshipCommand,
  OrderedRelationshipCommand,
  OrderedRelationshipDelta,
  OrderedRelationshipMove,
  RelationshipCommand,
  RelationshipDelta,
  RelationshipFact,
} from './command.js';
import type { RelationConstraintRejection } from './definition.js';

export type RelationshipCommandDiagnostic = {
  reason:
    | 'relationship_precondition_failed'
    | 'relation_constraint_rejected'
    | 'ordered_relationship_rejected';
  rejection: RelationConstraintRejection;
};

export type RelationshipCommandResult =
  | { status: 'applied'; delta: RelationshipDelta | OrderedRelationshipDelta }
  | { status: 'not-applied'; diagnostic: RelationshipCommandDiagnostic };

const hasValidDiagnosticParameters = (value: unknown) =>
  value === undefined ||
  (isRecord(value) &&
    Object.values(value).every(
      parameter =>
        parameter === null ||
        typeof parameter === 'string' ||
        (typeof parameter === 'number' && Number.isFinite(parameter)) ||
        typeof parameter === 'boolean',
    ));

export const isRelationConstraintRejection = (
  value: unknown,
): value is RelationConstraintRejection =>
  isRecord(value) &&
  value.version === 1 &&
  typeof value.code === 'string' &&
  typeof value.message === 'string' &&
  hasValidDiagnosticParameters(value.parameters);

export const isRelationshipCommandDiagnostic = (
  value: unknown,
): value is RelationshipCommandDiagnostic =>
  isRecord(value) &&
  (value.reason === 'relationship_precondition_failed' ||
    value.reason === 'relation_constraint_rejected' ||
    value.reason === 'ordered_relationship_rejected') &&
  isRelationConstraintRejection(value.rejection);

const isCanonicalRelationIdentity = (
  value: unknown,
): value is CanonicalRelationIdentity | CanonicalManyToManyRelationIdentity =>
  isRecord(value) &&
  typeof value.sourceEntityName === 'string' &&
  typeof value.targetEntityName === 'string' &&
  (typeof value.fieldName === 'string' ||
    (typeof value.relationName === 'string' && value.cardinality === 'many-to-many'));

export const isRelationshipFact = (value: unknown): value is RelationshipFact =>
  isRecord(value) &&
  isCanonicalRelationIdentity(value.relation) &&
  isEntityRef(value.source) &&
  value.source.entityName === value.relation.sourceEntityName &&
  isEntityRef(value.target) &&
  value.target.entityName === value.relation.targetEntityName;

const isOrderedPosition = (value: unknown, targetEntityName: string) =>
  isRecord(value) &&
  (value.before === null ||
    (isEntityRef(value.before) && value.before.entityName === targetEntityName)) &&
  (value.after === null ||
    (isEntityRef(value.after) && value.after.entityName === targetEntityName));

const isOrderedMove = (value: unknown): value is OrderedRelationshipMove =>
  isRecord(value) &&
  isRecord(value.relation) &&
  value.relation.cardinality === 'ordered-many' &&
  typeof value.relation.sourceEntityName === 'string' &&
  typeof value.relation.relationName === 'string' &&
  typeof value.relation.targetEntityName === 'string' &&
  isEntityRef(value.source) &&
  value.source.entityName === value.relation.sourceEntityName &&
  isEntityRef(value.member) &&
  value.member.entityName === value.relation.targetEntityName &&
  isOrderedPosition(value.from, value.relation.targetEntityName) &&
  isOrderedPosition(value.to, value.relation.targetEntityName);

export const isRelationshipCommandResult = (value: unknown): value is RelationshipCommandResult =>
  isRecord(value) &&
  ((value.status === 'applied' &&
    isRecord(value.delta) &&
    Array.isArray(value.delta.added) &&
    value.delta.added.every(isRelationshipFact) &&
    Array.isArray(value.delta.removed) &&
    value.delta.removed.every(isRelationshipFact) &&
    (value.delta.moved === undefined ||
      (Array.isArray(value.delta.moved) && value.delta.moved.every(isOrderedMove)))) ||
    (value.status === 'not-applied' && isRelationshipCommandDiagnostic(value.diagnostic)));

export const relationshipPreconditionDiagnostic = (
  command: RelationshipCommand | OrderedRelationshipCommand,
): RelationshipCommandDiagnostic => ({
  reason: 'relationship_precondition_failed',
  rejection: {
    version: 1,
    code: 'relationship_precondition_failed',
    message: 'Current Relation target did not match the command precondition.',
    parameters:
      command.kind === 'relationship-command'
        ? {
            sourceEntityName: command.relation.sourceEntityName,
            fieldName: command.relation.fieldName,
            targetEntityName: command.relation.targetEntityName,
          }
        : {
            sourceEntityName: command.relation.sourceEntityName,
            relationName: command.relation.relationName,
            targetEntityName: command.relation.targetEntityName,
          },
  },
});

export const relationshipConstraintDiagnostic = (
  rejection: RelationConstraintRejection,
): RelationshipCommandDiagnostic => ({ reason: 'relation_constraint_rejected', rejection });

export const appliedRelationshipCommand = (
  delta: RelationshipDelta | OrderedRelationshipDelta,
): RelationshipCommandResult => ({ status: 'applied', delta });

export const notAppliedRelationshipCommand = (
  command: RelationshipCommand | OrderedRelationshipCommand,
): RelationshipCommandResult => ({
  status: 'not-applied',
  diagnostic: relationshipPreconditionDiagnostic(command),
});

export const orderedRelationshipDiagnostic = (
  code: string,
  message: string,
  parameters?: RelationConstraintRejection['parameters'],
): RelationshipCommandDiagnostic => ({
  reason: 'ordered_relationship_rejected',
  rejection: {
    version: 1,
    code,
    message,
    ...(parameters ? { parameters } : {}),
  },
});

const diagnosticFromRecord = (
  value: Record<string, unknown>,
  command: RelationshipCommand | ManyToManyRelationshipCommand | OrderedRelationshipCommand,
): RelationshipCommandDiagnostic | undefined => {
  if (isRelationshipCommandDiagnostic(value.diagnostic)) return value.diagnostic;
  if (
    value.reason === 'relation_constraint_rejected' &&
    isRelationConstraintRejection(value.rejection)
  ) {
    return relationshipConstraintDiagnostic(value.rejection);
  }
  if (
    value.reason === 'ordered_relationship_rejected' &&
    isRelationConstraintRejection(value.rejection)
  ) {
    return { reason: 'ordered_relationship_rejected', rejection: value.rejection };
  }
  return value.reason === 'relationship_precondition_failed' &&
    (command.kind === 'relationship-command' || command.kind === 'ordered-relationship-command')
    ? relationshipPreconditionDiagnostic(command)
    : undefined;
};

export const relationshipCommandDiagnosticFromError = (
  error: unknown,
  command: RelationshipCommand | ManyToManyRelationshipCommand | OrderedRelationshipCommand,
): RelationshipCommandDiagnostic | undefined => {
  const seen = new Set<unknown>();
  const pending: unknown[] = [error];
  while (pending.length > 0 && seen.size < 64) {
    const current = pending.shift();
    if (!isRecord(current) || seen.has(current)) continue;
    seen.add(current);
    const diagnostic = diagnosticFromRecord(current, command);
    if (diagnostic) return diagnostic;
    for (const key of Reflect.ownKeys(current)) {
      const nested = current[key as keyof typeof current];
      if (isRecord(nested) && !seen.has(nested)) pending.push(nested);
    }
  }
  return undefined;
};
