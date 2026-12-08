import {
  appliedRelationshipCommand,
  entityRefsEqual,
  isReferenceFieldDefinition,
  liftEntityReferenceValue,
  notAppliedRelationshipCommand,
  selectionReferences,
  type AnyEntityRef,
  type OrderedRelationshipCommand,
  type OrderedRelationshipPosition,
  type RelationshipCommandResult,
} from '@ontahi/core';
import type { SqlEntityMapping } from '@ontahi/sql';

import { SqliteDataGraphError } from './command.js';
import { sqliteDialect, sqliteParameter, type SqliteDataGraphDatabase } from './database.js';
import {
  relationshipIdentity,
  relationshipSelection,
  selectRelationshipRef,
  selectRelationshipRows,
} from './relationship-rows.js';

const { quoteIdentifier: quote } = sqliteDialect;
const reject = (code: string, message: string): never => {
  throw new SqliteDataGraphError(message, 'ordered_relationship_rejected', undefined, {
    version: 1,
    code,
    message,
  });
};
const sameNeighbor = (left: AnyEntityRef | null, right: AnyEntityRef | null) =>
  left === null || right === null ? left === right : entityRefsEqual(left, right);
const positionAt = (members: AnyEntityRef[], index: number): OrderedRelationshipPosition => ({
  before: members[index + 1] ?? null,
  after: members[index - 1] ?? null,
});

const resolveMapping = (
  mappings: readonly SqlEntityMapping[],
  command: OrderedRelationshipCommand,
) => {
  const source = mappings.find(
    mapping => mapping.entity.name === command.relation.sourceEntityName,
  );
  const target = mappings.find(
    mapping => mapping.entity.name === command.relation.targetEntityName,
  );
  const relation = source?.entity.relations[command.relation.relationName];
  const edge = relation?.mapping;
  const inverse = relation?.targetField;
  const field = inverse && target?.entity.fields[inverse];
  if (
    !source ||
    !target ||
    relation?.relationKind !== 'hasMany' ||
    !relation.ordered ||
    relation.target.name !== target.entity.name ||
    !inverse ||
    !field ||
    !isReferenceFieldDefinition(field) ||
    field.target.name !== source.entity.name ||
    field.nullable ||
    field.optional ||
    edge?.type !== 'one-to-many' ||
    !edge.orderColumn ||
    edge.fromTable !== source.table ||
    edge.toTable !== target.table ||
    edge.toColumn !== target.columns[inverse] ||
    edge.toColumn === edge.orderColumn
  )
    throw new SqliteDataGraphError(
      'SQLite ordered moves require a mapped ordered Relation with a required inverse Reference Field.',
      'invalid_command',
    );
  const sourceField = Object.keys(source.columns).find(
    field => source.columns[field] === edge.fromColumn,
  );
  if (!sourceField)
    throw new SqliteDataGraphError(
      'SQLite ordered Relation source key is not mapped.',
      'invalid_command',
    );
  return {
    source,
    target,
    sourceField,
    inverse,
    field,
    ownerColumn: edge.toColumn,
    orderColumn: edge.orderColumn,
  };
};

const writeOrder = (
  database: SqliteDataGraphDatabase,
  mapping: SqlEntityMapping,
  ownerColumn: string,
  orderColumn: string,
  owner: unknown,
  members: AnyEntityRef[],
) => {
  const table = quote(mapping.table);
  const column = quote(orderColumn);
  const [state] = database
    .prepare(
      `SELECT MAX(${column}) AS maximum, COUNT(DISTINCT ${column}) AS positions,
      COUNT(*) FILTER (WHERE typeof(${column}) <> 'integer') AS invalid
      FROM ${table} WHERE ${quote(ownerColumn)} = ?`,
    )
    .all(sqliteParameter(owner)) as { maximum: number; positions: number; invalid: number }[];
  if (!state || Number(state.invalid) !== 0 || Number(state.positions) !== members.length)
    throw new SqliteDataGraphError(
      'SQLite ordered Relations require distinct integer positions per owner.',
      'invalid_command',
    );

  const temporaryBase = Math.max(Number(state.maximum), members.length);
  if (!Number.isSafeInteger(temporaryBase + members.length))
    throw new SqliteDataGraphError(
      'SQLite ordered Relation has no safe temporary position range.',
      'invalid_command',
    );

  const updates = members.map(ref => {
    const { where, parameters } = relationshipSelection(mapping, selectionReferences([ref]));
    const update = database.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${where}`);
    return (position: number) => {
      if (Number(update.run(position, ...parameters).changes) !== 1)
        throw new SqliteDataGraphError(
          'Expected exactly one SQLite member per position update.',
          'cardinality_mismatch',
        );
    };
  });
  // SQLite checks UNIQUE on each row. Vacate the occupied positions before placing the final order.
  updates.forEach((write, index) => write(temporaryBase + index + 1));
  updates.forEach((write, index) => write(index + 1));
};

export const runSqliteOrderedRelationshipCommand = (
  database: SqliteDataGraphDatabase,
  mappings: readonly SqlEntityMapping[],
  command: OrderedRelationshipCommand,
): RelationshipCommandResult => {
  const { source, target, sourceField, inverse, field, ownerColumn, orderColumn } = resolveMapping(
    mappings,
    command,
  );
  const requireEndpoint = (mapping: SqlEntityMapping, ref: AnyEntityRef, role: string) => {
    const rows = selectRelationshipRef(database, mapping, ref);
    if (!rows.length)
      reject(
        `ordered_relationship_${role}_not_found`,
        `Ordered Relationship ${role} was not found.`,
      );
    if (rows.length !== 1)
      throw new SqliteDataGraphError(
        'Expected exactly one SQLite ordered Relation endpoint.',
        'cardinality_mismatch',
      );
    return rows[0]!;
  };
  const owner = requireEndpoint(source, command.source, 'source')[sourceField];
  const resolveMember = (ref: AnyEntityRef, role: 'member' | 'anchor' | 'neighbor') => {
    const row = requireEndpoint(target, ref, role);
    if (row[inverse] !== owner)
      reject(
        `ordered_relationship_${role}_not_in_relation`,
        `Ordered Relationship ${role} is outside its source Relation.`,
      );
    return relationshipIdentity(target, row);
  };

  const member = resolveMember(command.member, 'member');
  const placement = command.position;
  const anchor =
    'at' in placement
      ? undefined
      : resolveMember('before' in placement ? placement.before : placement.after, 'anchor');
  const expected = command.precondition?.position;
  const members = selectRelationshipRows(
    database,
    target,
    {
      kind: 'predicate',
      fieldName: inverse,
      operator: 'eq',
      value: liftEntityReferenceValue(field, owner),
    },
    { orderBy: [orderColumn] },
  ).map(row => relationshipIdentity(target, row));
  const memberIndex = members.findIndex(candidate => entityRefsEqual(candidate, member));
  if (memberIndex < 0)
    reject(
      'ordered_relationship_member_not_in_relation',
      'Ordered Relationship member is outside its source Relation.',
    );

  const from = positionAt(members, memberIndex);
  if (expected) {
    const before = expected.before ? resolveMember(expected.before, 'neighbor') : null;
    const after = expected.after ? resolveMember(expected.after, 'neighbor') : null;
    if (!sameNeighbor(from.before, before) || !sameNeighbor(from.after, after)) {
      if (command.precondition?.onMismatch === 'skip')
        return notAppliedRelationshipCommand(command);
      throw new SqliteDataGraphError(
        'Ordered Relationship position did not match the precondition.',
        'relationship_precondition_failed',
      );
    }
  }

  const unchanged = () => appliedRelationshipCommand({ added: [], removed: [], moved: [] });
  if (anchor && entityRefsEqual(anchor, member)) return unchanged();
  const reordered = members.filter(candidate => !entityRefsEqual(candidate, member));
  let index: number;
  if ('at' in placement) {
    index = placement.at === 'start' ? 0 : reordered.length;
  } else {
    const anchorIndex = reordered.findIndex(candidate => entityRefsEqual(candidate, anchor!));
    if (anchorIndex < 0)
      reject(
        'ordered_relationship_anchor_not_in_relation',
        'Ordered Relationship anchor is outside its source Relation.',
      );
    index = 'before' in placement ? anchorIndex : anchorIndex + 1;
  }
  if (index === memberIndex) return unchanged();
  reordered.splice(index, 0, member);
  writeOrder(database, target, ownerColumn, orderColumn, owner, reordered);
  return appliedRelationshipCommand({
    added: [],
    removed: [],
    moved: [
      {
        relation: command.relation,
        source: command.source,
        member,
        from,
        to: positionAt(reordered, index),
      },
    ],
  });
};
