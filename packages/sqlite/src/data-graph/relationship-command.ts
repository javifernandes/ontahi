import {
  appliedRelationshipCommand,
  isReferenceFieldDefinition,
  liftEntityReferenceValue,
  lowerEntityReferenceValue,
  notAppliedRelationshipCommand,
  resolveDirectRelationConstraints,
  resolveDirectRelationCountConstraints,
  selectionAnd,
  selectionReferences,
  type AnyEntityRef,
  type RelationConstraintRejection,
  type RelationshipCommand,
  type RelationshipCommandResult,
  type SelectionExpression,
} from '@ontahi/core';
import { createSqlQueryCompiler, type SqlEntityMapping } from '@ontahi/sql';

import { runSqliteCommand, SqliteDataGraphError } from './command.js';
import { sqliteDialect, sqliteParameter, type SqliteDataGraphDatabase } from './database.js';

const { quoteIdentifier: quote } = sqliteDialect;
const { compileSelection } = createSqlQueryCompiler(sqliteDialect);
const invalid = (message: string) => new SqliteDataGraphError(message, 'invalid_command');
const rejected = (rejection: RelationConstraintRejection) =>
  new SqliteDataGraphError(rejection.message, 'relation_constraint_rejected', undefined, rejection);

const selectRows = (
  database: SqliteDataGraphDatabase,
  mapping: SqlEntityMapping,
  selection: SelectionExpression,
) => {
  const values: unknown[] = [];
  const where = compileSelection(selection, mapping, values);
  const columns = Object.entries(mapping.columns).map(
    ([field, column]) => `${quote(column)} AS ${quote(field)}`,
  );
  return database
    .prepare(`SELECT ${columns.join(', ')} FROM ${quote(mapping.table)} WHERE ${where} LIMIT 2`)
    .all(...values.map(sqliteParameter)) as Record<string, unknown>[];
};

const requireRow = (
  database: SqliteDataGraphDatabase,
  mapping: SqlEntityMapping,
  selection: SelectionExpression,
) => {
  const rows = selectRows(database, mapping, selection);
  if (rows.length !== 1)
    throw new SqliteDataGraphError(
      `Expected exactly one SQLite ${mapping.entity.name} row for the Relation endpoint.`,
      'cardinality_mismatch',
    );
  return rows[0]!;
};

export const runSqliteRelationshipCommand = (
  database: SqliteDataGraphDatabase,
  mappings: readonly SqlEntityMapping[],
  command: RelationshipCommand,
): RelationshipCommandResult => {
  const { relation, precondition } = command;
  const source = mappings.find(mapping => mapping.entity.name === relation.sourceEntityName);
  const target = mappings.find(mapping => mapping.entity.name === relation.targetEntityName);
  const field = source?.entity.fields[relation.fieldName];
  const column = source?.columns[relation.fieldName];
  if (
    !source ||
    !target ||
    !field ||
    !isReferenceFieldDefinition(field) ||
    !column ||
    field.target.name !== target.entity.name
  )
    throw invalid('SQLite Relationship Command requires a mapped Reference Field.');

  for (const [ref, mapping] of [
    [command.source, source],
    [command.target, target],
    [precondition?.currentTarget, target],
  ] as const) {
    if (ref && (ref.entityName !== mapping.entity.name || !Object.keys(ref.locator).length))
      throw invalid('SQLite Relationship Ref has the wrong Entity or an empty locator.');
  }

  const sourceSelection = selectionReferences([command.source]);
  const current = requireRow(database, source, sourceSelection)[relation.fieldName];
  const currentTarget = liftEntityReferenceValue(field, current) as AnyEntityRef | null | undefined;
  const fact = (target: AnyEntityRef) => ({ relation, source: command.source, target });
  const unchanged = () => appliedRelationshipCommand({ added: [], removed: [] });
  const update = (value: AnyEntityRef | null) =>
    runSqliteCommand(database, source, {
      kind: 'command',
      operation: 'update',
      root: source.entity,
      cardinality: 'one',
      selection: sourceSelection,
      payload: { [relation.fieldName]: value },
    });

  if (command.action === 'unlink') {
    if (!field.nullable && !field.optional)
      throw invalid('A required SQLite Relation cannot be cleared.');
    if (
      !currentTarget ||
      (command.target && current !== lowerEntityReferenceValue(field, command.target))
    )
      return unchanged();
    update(null);
    return appliedRelationshipCommand({ added: [], removed: [fact(currentTarget)] });
  }

  if (!command.target) throw invalid('SQLite link requires a target Ref.');
  if (precondition && current !== lowerEntityReferenceValue(field, precondition.currentTarget)) {
    if (precondition.onMismatch === 'skip') return notAppliedRelationshipCommand(command);
    throw new SqliteDataGraphError(
      'Current Relation target did not match the precondition.',
      'relationship_precondition_failed',
    );
  }

  const next = lowerEntityReferenceValue(field, command.target);
  const targetSelection = selectionReferences([command.target]);
  const targetRow = requireRow(database, target, targetSelection);
  for (const rule of resolveDirectRelationConstraints(relation, source.entity, target.entity)) {
    const [mapping, selection] =
      rule.participant === 'source' ? [source, sourceSelection] : [target, targetSelection];
    if (selectRows(database, mapping, selectionAnd(selection, rule.selection)).length !== 1)
      throw rejected(rule.rejection);
  }
  if (current === next) return unchanged();

  const countRules = resolveDirectRelationCountConstraints(relation, source.entity, target.entity);
  if (countRules.length) {
    const [row] = database
      .prepare(`SELECT COUNT(*) AS count FROM ${quote(source.table)} WHERE ${quote(column)} = ?`)
      .all(sqliteParameter(next)) as { count: number | bigint }[];
    for (const rule of countRules) {
      const limit = targetRow[rule.fieldName];
      if (typeof limit !== 'number')
        throw invalid('SQLite Relation count limit must be a stored number.');
      if (Number(row!.count) + 1 > limit) throw rejected(rule.rejection);
    }
  }

  update(command.target);
  return appliedRelationshipCommand({
    added: [fact(command.target)],
    removed: currentTarget ? [fact(currentTarget)] : [],
  });
};
