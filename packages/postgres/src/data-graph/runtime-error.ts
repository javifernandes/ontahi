import type { RelationConstraintRejection } from '@ontahi/core';

export type PostgresDataGraphErrorReason =
  | 'execution_failed'
  | 'invalid_command'
  | 'cardinality_mismatch'
  | 'authorization_denied'
  | 'entity_mutation_condition_not_met'
  | 'relation_constraint_rejected'
  | 'ordered_relationship_rejected'
  | 'relationship_precondition_failed';

export class PostgresDataGraphError extends Error {
  readonly _tag = 'PostgresDataGraphError';

  constructor(
    message: string,
    readonly reason: PostgresDataGraphErrorReason = 'execution_failed',
    readonly cause?: unknown,
    readonly rejection?: RelationConstraintRejection,
  ) {
    super(message);
  }
}
