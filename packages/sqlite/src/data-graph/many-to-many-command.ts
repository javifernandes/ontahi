import {
  appliedRelationshipCommand,
  getEntityIdentityLocator,
  resolveManyToManyRelationConstraints,
  selectionAnd,
  selectionReferences,
  type ManyToManyRelationshipCommand,
  type RelationshipCommandResult,
  type RelationshipEndpointSelection,
  type RelationshipFact,
} from '@ontahi/core';
import type { SqlEntityMapping } from '@ontahi/sql';

import { SqliteDataGraphError } from './command.js';
import { sqliteDialect, sqliteParameter, type SqliteDataGraphDatabase } from './database.js';
import {
  relationshipIdentity,
  selectRelationshipRef,
  selectRelationshipRows,
} from './relationship-rows.js';

const { quoteIdentifier: quote } = sqliteDialect;

const endpoints = (
  database: SqliteDataGraphDatabase,
  mapping: SqlEntityMapping,
  endpoint: RelationshipEndpointSelection,
  keyColumn: string,
) => {
  if (endpoint.entityName !== mapping.entity.name)
    throw new SqliteDataGraphError('Invalid SQLite Relation endpoint Entity.', 'invalid_command');
  if (endpoint.selection.kind === 'references') {
    for (const ref of endpoint.selection.refs) {
      if (selectRelationshipRef(database, mapping, ref).length !== 1)
        throw new SqliteDataGraphError(
          'Expected exactly one SQLite row for each explicit Relation endpoint.',
          'cardinality_mismatch',
        );
    }
  }
  return selectRelationshipRows(database, mapping, endpoint.selection, { orderBy: [keyColumn] });
};

export const runSqliteManyToManyCommand = (
  database: SqliteDataGraphDatabase,
  mappings: readonly SqlEntityMapping[],
  command: ManyToManyRelationshipCommand,
): RelationshipCommandResult => {
  const source = mappings.find(
    mapping => mapping.entity.name === command.relation.sourceEntityName,
  );
  const target = mappings.find(
    mapping => mapping.entity.name === command.relation.targetEntityName,
  );
  const relation = source?.entity.relations[command.relation.relationName];
  const edge = relation?.mapping;
  const sourceKeys = source && getEntityIdentityLocator(source.entity)?.locator.fields;
  const targetKeys = target && getEntityIdentityLocator(target.entity)?.locator.fields;
  if (
    !source ||
    !target ||
    relation?.relationKind !== 'manyToMany' ||
    relation.target.name !== target.entity.name ||
    edge?.type !== 'many-to-many' ||
    sourceKeys?.length !== 1 ||
    targetKeys?.length !== 1 ||
    edge.fromTable !== source.table ||
    edge.toTable !== target.table ||
    edge.fromColumn !== source.columns[sourceKeys[0]!] ||
    edge.toColumn !== target.columns[targetKeys[0]!]
  )
    throw new SqliteDataGraphError(
      'SQLite many-to-many requires a mapped join table and single-field endpoint identities.',
      'invalid_command',
    );

  const participants = {
    source: endpoints(database, source, command.sources, edge.fromColumn),
    target: endpoints(database, target, command.targets, edge.toColumn),
  };
  const linking = command.action === 'link';
  if (linking) {
    for (const rule of resolveManyToManyRelationConstraints(
      relation,
      source.entity,
      target.entity,
    )) {
      const mapping = rule.participant === 'source' ? source : target;
      for (const row of participants[rule.participant]) {
        const selection = selectionAnd(
          selectionReferences([relationshipIdentity(mapping, row)]),
          rule.selection,
        );
        if (selectRelationshipRows(database, mapping, selection, { limit: 2 }).length !== 1)
          throw new SqliteDataGraphError(
            rule.rejection.message,
            'relation_constraint_rejected',
            undefined,
            rule.rejection,
          );
      }
    }
  }

  const table = quote(edge.throughTable);
  const from = quote(edge.throughFromColumn);
  const to = quote(edge.throughToColumn);
  const statement = database.prepare(
    linking
      ? `INSERT INTO ${table} (${from}, ${to}) VALUES (?, ?) ON CONFLICT (${from}, ${to}) DO NOTHING`
      : `DELETE FROM ${table} WHERE ${from} = ? AND ${to} = ?`,
  );
  const changed: RelationshipFact[] = [];
  for (const sourceRow of participants.source) {
    for (const targetRow of participants.target) {
      const affected = Number(
        statement.run(
          sqliteParameter(sourceRow[sourceKeys[0]!]),
          sqliteParameter(targetRow[targetKeys[0]!]),
        ).changes,
      );
      if (affected > 1)
        throw new SqliteDataGraphError(
          'SQLite join table contains duplicate edges.',
          'cardinality_mismatch',
        );
      if (affected === 1)
        changed.push({
          relation: command.relation,
          source: relationshipIdentity(source, sourceRow),
          target: relationshipIdentity(target, targetRow),
        });
    }
  }
  return appliedRelationshipCommand({
    added: linking ? changed : [],
    removed: linking ? [] : changed,
  });
};
