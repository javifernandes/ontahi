import {
  RelationQueryBuilder,
  lowerSelectionReferences,
  lowerEntityReferenceSelection,
  isDerivedFieldDefinition,
  hasRelationImage,
  graphSchema,
  parseGraphSchema,
  resolveQuerySpec,
  resolveRelationFields,
  type AnyRelationQueryBuilder,
  type QueryOrView,
  type QuerySpec,
  type SelectionExpression,
  type SelectionPredicate,
} from '@ontahi/core';

import { createSqlDerivedFieldCompiler } from './derived-field.js';
import type { SqlDialect } from './dialect.js';
import type { SqlEntityMapping } from './mapping.js';
import { compileRelationImage } from './relation-image.js';

export type ParameterizedSql = {
  text: string;
  values: unknown[];
};

export type SqlSelectionLeafCompiler = (
  predicate: SelectionPredicate,
  quotedColumn: string,
  values: unknown[],
) => string;
export const createSqlQueryCompiler = (dialect: SqlDialect) => {
  const quoteIdentifier = dialect.quoteIdentifier;
  const compileSqlDerivedField = createSqlDerivedFieldCompiler(dialect);
  const resolveSqlFieldSql = (mapping: SqlEntityMapping, fieldName: string) => {
    const column = mapping.columns[fieldName];
    if (column) return quoteIdentifier(column);

    const field = mapping.entity.fields[fieldName];
    if (field && isDerivedFieldDefinition(field) && field.derived.expression) {
      return compileSqlDerivedField(mapping.entity, mapping, field.derived.expression);
    }
    return undefined;
  };

  const compileSqlSelectionTree = (
    expression: SelectionExpression,
    mapping: SqlEntityMapping,
    values: unknown[],
    compileLeaf: (...args: [...Parameters<SqlSelectionLeafCompiler>, SqlEntityMapping]) => string,
    description: string,
    context?: { mappings: readonly SqlEntityMapping[]; qualifier: string; nextAlias: () => string },
  ): string => {
    switch (expression.kind) {
      case 'relation-image':
        if (!context)
          throw new TypeError('SQL relation-image Selections require explicit read mappings.');
        return compileRelationImage(
          expression,
          mapping,
          context,
          dialect,
          (expression, source, qualifier) =>
            compileSqlSelectionTree(expression, source, values, compileLeaf, description, {
              ...context,
              qualifier,
            }),
        );
      case 'all':
        return 'TRUE';
      case 'none':
        return 'FALSE';
      case 'and':
      case 'or':
        return `(${expression.operands
          .map(operand =>
            compileSqlSelectionTree(operand, mapping, values, compileLeaf, description, context),
          )
          .join(expression.kind === 'and' ? ' AND ' : ' OR ')})`;
      case 'not':
        return `(NOT ${compileSqlSelectionTree(
          expression.operand,
          mapping,
          values,
          compileLeaf,
          description,
          context,
        )})`;
      case 'references':
        throw new Error(`SQL ${description} references could not be lowered.`);
    }

    const predicate = lowerEntityReferenceSelection(mapping.entity, expression);
    if (predicate.kind !== 'predicate') {
      throw new Error(`SQL ${description} predicate could not be lowered.`);
    }
    if (context && !mapping.columns[predicate.fieldName])
      throw new TypeError(
        `Relation-image reads currently require stored filter fields: ${mapping.entity.name}.${predicate.fieldName}.`,
      );
    const fieldSql = context
      ? `${quoteIdentifier(context.qualifier)}.${quoteIdentifier(mapping.columns[predicate.fieldName]!)}`
      : resolveSqlFieldSql(mapping, predicate.fieldName);
    if (!fieldSql)
      throw new Error(`Field ${mapping.entity.name}.${predicate.fieldName} is not mapped.`);
    return compileLeaf(predicate, fieldSql, values, mapping);
  };

  const compileSqlSelectionWith = (
    expression: SelectionExpression,
    mapping: SqlEntityMapping,
    values: unknown[],
    compileLeaf: SqlSelectionLeafCompiler,
    description = 'selection',
  ): string =>
    compileSqlSelectionTree(
      lowerSelectionReferences(expression),
      mapping,
      values,
      (predicate, column, values) => compileLeaf(predicate, column, values),
      description,
    );

  const compileSqlSelectionLeaf = (
    predicate: SelectionPredicate,
    quotedColumn: string,
    values: unknown[],
    mapping: SqlEntityMapping,
  ) => {
    const bind = (value: unknown) => {
      values.push(
        dialect.encodeSelectionValue
          ? dialect.encodeSelectionValue(mapping.entity, predicate.fieldName, value)
          : value,
      );
      return dialect.placeholder(values.length);
    };
    if (
      predicate.operator === 'isNull' ||
      (predicate.operator === 'eq' && predicate.value === null)
    )
      return `${quotedColumn} IS NULL`;
    if (predicate.operator === 'in') {
      if (predicate.values.length === 0) return 'FALSE';
      const placeholders = predicate.values.map(bind);
      return `${quotedColumn} IN (${placeholders.join(', ')})`;
    }

    const operator = {
      eq: '=',
      lte: '<=',
      lt: '<',
      gte: '>=',
      gt: '>',
    }[predicate.operator];
    return `${quotedColumn} ${operator} ${bind(predicate.value)}`;
  };

  const compileSqlSelection = (
    expression: SelectionExpression,
    mapping: SqlEntityMapping,
    values: unknown[],
  ): string =>
    compileSqlSelectionTree(
      lowerSelectionReferences(expression),
      mapping,
      values,
      compileSqlSelectionLeaf,
      'selection',
    );

  const collectSelectedFieldNames = (selection: Record<string, unknown>) => {
    const selected = new Set<string>();
    const visit = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      if ((value as { kind?: string }).kind === 'field-ref') {
        selected.add((value as { fieldName: string }).fieldName);
        return;
      }
      if (value instanceof RelationQueryBuilder) return;
      Object.values(value as Record<string, unknown>).forEach(visit);
    };
    Object.values(selection).forEach(visit);
    return selected;
  };

  const collectRelationBuilders = (spec: QuerySpec) => {
    const relations: AnyRelationQueryBuilder[] = [];
    const visit = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      if (value instanceof RelationQueryBuilder) {
        relations.push(value);
        return;
      }
      Object.values(value as Record<string, unknown>).forEach(visit);
    };
    Object.values(spec.select ?? {}).forEach(visit);
    Object.values(spec.includes ?? {}).forEach(visit);
    return relations;
  };

  const relationSourceField = (mapping: SqlEntityMapping, relation: AnyRelationQueryBuilder) => {
    const node = relation.toNodeSpec();
    const definition = mapping.entity.relations[node.relationName];
    if (definition?.relationKind !== 'manyToMany') {
      return resolveRelationFields(mapping.entity, node.relationName, node).sourceField;
    }
    if (definition.mapping?.type !== 'many-to-many') {
      throw new Error(
        `SQL many-to-many Relation ${mapping.entity.name}.${node.relationName} is not mapped.`,
      );
    }
    const sourceField = Object.entries(mapping.columns).find(
      ([, column]) => column === definition.mapping!.fromColumn,
    )?.[0];
    if (!sourceField) {
      throw new Error(
        `SQL many-to-many Relation ${mapping.entity.name}.${node.relationName} does not match Entity mappings.`,
      );
    }
    return sourceField;
  };

  const columnForField = (mapping: SqlEntityMapping, spec: QuerySpec, fieldName: string) => {
    const column = mapping.columns[fieldName];
    if (column) return `${quoteIdentifier(column)} AS ${quoteIdentifier(fieldName)}`;

    const field = spec.root.fields[fieldName];
    if (!field || !isDerivedFieldDefinition(field) || !field.derived.expression) {
      throw new Error(`Field ${spec.root.name}.${fieldName} is not mapped.`);
    }
    return `${compileSqlDerivedField(spec.root, mapping, field.derived.expression)} AS ${quoteIdentifier(fieldName)}`;
  };

  const columnsFor = (
    mapping: SqlEntityMapping,
    spec: QuerySpec,
    projectedFields?: readonly string[],
  ) => {
    if (!spec.select && !projectedFields) {
      return [
        ...Object.entries(mapping.columns).map(
          ([field, column]) => `${quoteIdentifier(column)} AS ${quoteIdentifier(field)}`,
        ),
        ...Object.entries(spec.root.fields)
          .filter(([, field]) => isDerivedFieldDefinition(field))
          .map(([fieldName]) => columnForField(mapping, spec, fieldName)),
      ];
    }

    const selected = projectedFields
      ? new Set(projectedFields)
      : collectSelectedFieldNames(spec.select!);
    if (!projectedFields) {
      collectRelationBuilders(spec).forEach(relation =>
        selected.add(relationSourceField(mapping, relation)),
      );
    }
    const columns = [...selected].map(fieldName => columnForField(mapping, spec, fieldName));
    return columns.length > 0 ? columns : [`1 AS ${quoteIdentifier('__ontahi_row')}`];
  };

  const compileSqlQuery = <TParams, TResult>(
    queryOrView: QueryOrView<TParams, TResult>,
    params: TParams,
    mapping: SqlEntityMapping,
    options: {
      count?: boolean;
      projectedFields?: readonly string[];
      physicalOrderBy?: readonly string[];
      /** Receiver-owned mappings, only for trusted local relation-image reads. */
      selectionMappings?: readonly SqlEntityMapping[];
    } = {},
  ): ParameterizedSql => {
    const spec = resolveQuerySpec(queryOrView, params) as QuerySpec;
    if (spec.root !== mapping.entity) {
      throw new Error(`SQL mapping does not match query root ${spec.root.name}.`);
    }

    const values: unknown[] = [];
    let selection: string;
    if (hasRelationImage(spec.selection) && options.selectionMappings) {
      const entities = options.selectionMappings.map(mapping => mapping.entity);
      const ast = parseGraphSchema(graphSchema.selection(spec.root, { entities }), {
        kind: 'selection',
        entityName: spec.root.name,
        expression: spec.selection,
      });
      let alias = 0;
      const tables = new Set([
        mapping.table,
        ...options.selectionMappings.map(mapping => mapping.table),
      ]);
      selection = compileSqlSelectionTree(
        lowerSelectionReferences(ast.expression),
        mapping,
        values,
        compileSqlSelectionLeaf,
        'selection',
        {
          mappings: options.selectionMappings,
          qualifier: mapping.table,
          nextAlias: () => {
            let name: string;
            do {
              name = `__ontahi_image_${alias++}`;
            } while (tables.has(name));
            return name;
          },
        },
      );
    } else selection = compileSqlSelection(spec.selection, mapping, values);
    let order = '';
    if (!options.count && spec.orderBy.length > 0) {
      order = spec.orderBy
        .map(orderSpec => {
          const fieldSql = resolveSqlFieldSql(mapping, orderSpec.fieldName);
          if (!fieldSql) {
            throw new Error(`Field ${mapping.entity.name}.${orderSpec.fieldName} is not mapped.`);
          }
          return dialect.order(
            fieldSql,
            orderSpec.direction,
            orderSpec.direction === 'asc' ? 'first' : 'last',
          );
        })
        .join(', ');
    } else if (!options.count) {
      order = (options.physicalOrderBy ?? [])
        .map(column => dialect.order(quoteIdentifier(column), 'asc', 'last'))
        .join(', ');
    }
    const limit = !options.count && spec.limit != null ? ` LIMIT ${spec.limit}` : '';

    const projection = options.count
      ? `${dialect.countExpression} AS ${quoteIdentifier('count')}`
      : columnsFor(mapping, spec, options.projectedFields).join(', ');
    const orderClause = order ? ` ORDER BY ${order}` : '';
    return {
      text: `SELECT ${projection} FROM ${quoteIdentifier(mapping.table)} WHERE ${selection}${orderClause}${limit}`,
      values,
    };
  };

  return {
    compileRelationScope: (
      scope: Extract<SelectionExpression, { kind: 'relation-image' }>,
      mapping: SqlEntityMapping,
      mappings: readonly SqlEntityMapping[],
      values: unknown[],
      sourceLockClause: (quotedAlias: string) => string,
    ) => {
      parseGraphSchema(
        graphSchema.selection(mapping.entity, {
          entities: mappings.map(entry => entry.entity),
        }),
        { kind: 'selection', entityName: mapping.entity.name, expression: scope },
      );
      let alias = 0;
      return compileRelationImage(
        scope,
        mapping,
        {
          mappings,
          qualifier: mapping.table,
          nextAlias: () => {
            let name: string;
            do {
              name = `__ontahi_guard_${alias++}`;
            } while (mappings.some(entry => entry.table === name));
            return name;
          },
          sourceLockClause,
        },
        dialect,
        (expression, source, qualifier) =>
          compileSqlSelectionTree(expression, source, values, compileSqlSelectionLeaf, 'guard', {
            mappings,
            qualifier,
            nextAlias: () => {
              throw new TypeError('Nested guard');
            },
          }),
      );
    },
    compileQuery: compileSqlQuery,
    compileSelection: compileSqlSelection,
    compileSelectionWith: compileSqlSelectionWith,
  };
};
