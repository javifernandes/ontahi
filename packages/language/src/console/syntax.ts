import type { SyntaxNode, Tree } from '@lezer/common';

import type { Dialect } from '../dialects/contract.js';
import type {
  SelectionLanguageRange,
  SelectionDocumentSyntax,
  ConsoleLanguageDiagnostic,
  ConsoleOrderBySyntax,
  ConsoleGraphReadSyntax,
  ConsoleFilterSyntax,
  ConsoleMembershipStep,
  ConsoleDocumentSyntax,
  ConsoleDocumentParseResult,
} from '../model/contracts.js';
import {
  rangeOf,
  tokenOf,
  firstChildNamed,
  expressionSyntax,
  syntaxDiagnosticMessage,
  invalidStringRanges,
} from '../selection/syntax.js';

import { parseConsoleFactory } from './factories.js';
import { parseStructuredValue } from './structured-value.js';

const parsedStructuredValue = (document: string, node: SyntaxNode | null | undefined) => {
  if (!node) return undefined;
  try {
    return parseStructuredValue(document.slice(node.from, node.to));
  } catch {
    return undefined;
  }
};

const invalidStructuredValueRanges = (syntax: ConsoleDocumentSyntax): SelectionLanguageRange[] => {
  const expression = syntax.expression;
  if (expression?.kind === 'operation')
    return expression.input && expression.inputValue === undefined ? [expression.input] : [];
  if (expression?.kind === 'relationship-command')
    return [
      expression.source && expression.sourceValue === undefined ? expression.source : undefined,
      expression.endpoint && expression.endpointValue === undefined
        ? expression.endpoint
        : undefined,
      expression.anchor && expression.anchorValue === undefined ? expression.anchor : undefined,
    ].filter((range): range is SelectionLanguageRange => range !== undefined);
  if (expression?.kind !== 'entity-mutation') return [];
  return [
    expression.target && expression.targetValue === undefined ? expression.target : undefined,
    expression.values && expression.valuesValue === undefined ? expression.values : undefined,
  ].filter((range): range is SelectionLanguageRange => range !== undefined);
};

export const consoleTerminalToken = (terminal: SyntaxNode | null | undefined, document: string) => {
  for (const [nodeName, kind] of [
    ['First', 'first-member'],
    ['One', 'one-member'],
    ['Many', 'many-member'],
    ['Count', 'count-member'],
    ['Exists', 'exists-member'],
  ] as const) {
    const node = terminal?.getChild(nodeName);
    if (node) return tokenOf(kind, node, document);
  }
  return undefined;
};

export const consoleSyntaxFromTree = (document: string, tree: Tree): ConsoleDocumentSyntax => {
  const consoleExpression = tree.topNode.getChild('ConsoleExpression');
  const declarativeExpression = tree.topNode.getChild('DeclarativeConsoleExpression');
  const operation =
    consoleExpression?.getChild('OperationInvocationExpression') ??
    declarativeExpression?.getChild('DeclarativeOperationInvocationExpression');
  if (operation) {
    const input = operation.getChild('StructuredValue');
    return {
      kind: 'console-document',
      from: 0,
      to: document.length,
      expression: {
        kind: 'operation',
        ...rangeOf(operation),
        steps: [],
        factories: [],
        navigations: [],
        entity: tokenOf('entity-name', operation.getChild('EntityName'), document),
        operation: tokenOf(
          'operation-name',
          operation.getChild('OperationName')?.getChild('Identifier') ?? null,
          document,
        ),
        input: input ? rangeOf(input) : undefined,
        inputValue: parsedStructuredValue(document, input),
      },
    };
  }
  const relationshipCommand =
    consoleExpression?.getChild('TsOrderedRelationshipMoveExpression') ??
    consoleExpression?.getChild('RelationshipCommandExpression')?.firstChild ??
    declarativeExpression?.getChild('RelationshipCommandExpression')?.firstChild;
  if (relationshipCommand) {
    const members = relationshipCommand.getChildren('RelationshipMemberRef');
    const chained = relationshipCommand.name === 'TsOrderedRelationshipMoveExpression';
    const entities = chained
      ? [
          relationshipCommand.getChild('EntityName'),
          ...members.map(member => member.getChild('EntityName')),
        ]
      : relationshipCommand.getChildren('EntityName');
    const objects = chained
      ? [
          relationshipCommand.getChild('StructuredObject'),
          ...members.map(member => member.getChild('StructuredObject')),
        ]
      : relationshipCommand.getChildren('StructuredObject');
    const [source, endpoint, anchor] = objects;
    const at = parsedStructuredValue(document, relationshipCommand.getChild('StringLiteral'));
    const relationshipAction = relationshipCommand.name.includes('Attach')
      ? 'attach'
      : relationshipCommand.name.includes('Detach')
        ? 'detach'
        : 'move';
    const placement = relationshipCommand.getChild('Before')
      ? 'before'
      : relationshipCommand.getChild('After')
        ? 'after'
        : relationshipCommand.getChild('Start') || at === 'start'
          ? 'start'
          : relationshipCommand.getChild('End') || at === 'end'
            ? 'end'
            : undefined;
    return {
      kind: 'console-document',
      from: 0,
      to: document.length,
      expression: {
        kind: 'relationship-command',
        ...rangeOf(relationshipCommand),
        steps: [],
        factories: [],
        navigations: [],
        relationshipAction,
        entity: tokenOf('entity-name', entities[0], document),
        source: source ? rangeOf(source) : undefined,
        sourceValue: parsedStructuredValue(document, source),
        relation: tokenOf(
          'relation-name',
          relationshipCommand.getChild('RelationName')?.getChild('Identifier') ?? null,
          document,
        ),
        endpointEntity: tokenOf('entity-name', entities[1], document),
        endpoint: endpoint ? rangeOf(endpoint) : undefined,
        endpointValue: parsedStructuredValue(document, endpoint),
        placement,
        anchorEntity: tokenOf('entity-name', entities[2], document),
        anchor: anchor ? rangeOf(anchor) : undefined,
        anchorValue: parsedStructuredValue(document, anchor),
      },
    };
  }
  const directMutation =
    consoleExpression?.getChild('EntityMutationExpression')?.firstChild ??
    declarativeExpression?.firstChild;
  const selectionMutation = consoleExpression
    ?.getChild('GraphReadExpression')
    ?.getChild('SelectionMutationTerminal');
  const mutation = selectionMutation?.parent ?? directMutation;
  const mutationAction = directMutation?.name.includes('EntityCreate')
    ? 'create'
    : directMutation?.name.includes('EntityUpdate') || selectionMutation?.getChild('Update')
      ? 'update'
      : directMutation?.name.includes('EntityDelete') || selectionMutation?.getChild('Delete')
        ? 'delete'
        : undefined;
  if (mutation && mutationAction) {
    const objects = directMutation
      ? mutation.getChildren('StructuredObject')
      : (selectionMutation?.getChildren('StructuredObject') ?? []);
    const where =
      mutation.getChildren('WhereClause').at(-1) ??
      mutation.getChild('DeclarativeMutationWhereClause');
    const selection = expressionSyntax(where?.getChild('OrExpression') ?? null, document);
    const filter: ConsoleFilterSyntax | undefined = where
      ? {
          kind: 'filter',
          ...rangeOf(where),
          where: tokenOf('where-member', where.getChild('Where'), document),
          whereOpen: tokenOf(
            'open-parenthesis',
            where.getChild('OpenParen') ?? where.getChild('OpenBrace'),
            document,
          ),
          selection,
          whereClose: tokenOf(
            'close-parenthesis',
            where.getChild('CloseParen') ?? where.getChild('CloseBrace'),
            document,
          ),
        }
      : undefined;
    const targetObject = mutationAction === 'create' || where ? undefined : objects[0];
    const valuesObject =
      mutationAction === 'delete'
        ? undefined
        : objects[mutationAction === 'create' || where ? 0 : 1];
    return {
      kind: 'console-document',
      from: 0,
      to: document.length,
      expression: {
        kind: 'entity-mutation',
        action: mutationAction,
        ...rangeOf(mutation),
        steps: filter ? [filter] : [],
        factories: [],
        navigations: [],
        entity: tokenOf('entity-name', mutation.getChild('EntityName'), document),
        target: targetObject && rangeOf(targetObject),
        targetValue: parsedStructuredValue(document, targetObject),
        values: valuesObject && rangeOf(valuesObject),
        valuesValue: parsedStructuredValue(document, valuesObject),
      },
    };
  }
  const graphRead =
    consoleExpression?.getChild('GraphReadExpression') ??
    declarativeExpression?.getChild('DeclarativeGraphReadExpression') ??
    tree.topNode.getChild('GraphReadExpression');
  if (!graphRead) {
    return { kind: 'console-document', from: 0, to: document.length };
  }

  const steps: ConsoleMembershipStep[] = [];
  for (let node = graphRead.firstChild; node; node = node.nextSibling) {
    if (
      ['FactoryClause', 'DeclarativeFactoryClause', 'DeclarativeFactoryIntersection'].includes(
        node.name,
      )
    ) {
      steps.push({ ...parseConsoleFactory(node, document)!, kind: 'factory' });
    } else if (['NavigationClause', 'DeclarativeNavigationClause'].includes(node.name)) {
      steps.push({
        kind: 'navigation',
        ...rangeOf(node),
        name: tokenOf('navigation-name', node.getChild('NavigationName'), document),
      });
    } else if (['WhereClause', 'DeclarativeWhereClause'].includes(node.name)) {
      steps.push({
        kind: 'filter',
        ...rangeOf(node),
        where: tokenOf('where-member', node.getChild('Where'), document),
        whereOpen: tokenOf('open-parenthesis', node.getChild('OpenParen'), document),
        selection: expressionSyntax(node.getChild('OrExpression'), document),
        whereClose: tokenOf('close-parenthesis', node.getChild('CloseParen'), document),
      });
    }
  }
  const last = steps.at(-1);
  const filter = last?.kind === 'filter' ? last : undefined;
  const orderClause = firstChildNamed(graphRead, ['OrderByClause', 'DeclarativeOrderByClause']);
  const limitClause = firstChildNamed(graphRead, ['LimitClause', 'DeclarativeLimitClause']);
  const readTerminal = graphRead.getChild('ReadTerminal');
  const limitValueToken = tokenOf(
    'number-literal',
    limitClause?.getChild('NumberLiteral') ?? null,
    document,
  );
  return {
    kind: 'console-document',
    from: 0,
    to: document.length,
    expression: {
      kind: 'graph-read',
      ...rangeOf(graphRead),
      steps,
      factories: steps.filter(step => step.kind === 'factory'),
      navigations: steps.filter(step => step.kind === 'navigation'),
      entity: tokenOf('entity-name', graphRead.getChild('EntityName'), document),
      where: filter?.where,
      whereOpen: filter?.whereOpen,
      selection: filter?.selection,
      whereClose: filter?.whereClose,
      orderBy: orderClause
        ? {
            ...rangeOf(orderClause),
            by: tokenOf('by-keyword', orderClause.getChild('By'), document),
            open: tokenOf('open-parenthesis', orderClause.getChild('OpenParen'), document),
            field: tokenOf('field-name', orderClause.getChild('FieldName'), document),
            comma: tokenOf('comma', orderClause.getChild('Comma'), document),
            direction: tokenOf(
              'order-direction',
              firstChildNamed(orderClause, ['OrderDirection', 'DeclarativeOrderDirection']),
              document,
            ),
            close: tokenOf('close-parenthesis', orderClause.getChild('CloseParen'), document),
          }
        : undefined,
      limit: tokenOf('limit-member', limitClause?.getChild('Limit') ?? null, document),
      limitOpen: tokenOf('open-parenthesis', limitClause?.getChild('OpenParen') ?? null, document),
      limitValue: limitValueToken
        ? { ...limitValueToken, value: Number(limitValueToken.text) }
        : undefined,
      limitClose: tokenOf(
        'close-parenthesis',
        limitClause?.getChild('CloseParen') ?? null,
        document,
      ),
      terminal: consoleTerminalToken(readTerminal, document),
      terminalOpen: tokenOf('open-parenthesis', graphRead.getChild('OpenParen'), document),
      terminalClose: tokenOf('close-parenthesis', graphRead.getChild('CloseParen'), document),
    },
  };
};

export const consoleOrderStructureDiagnostic = (order: ConsoleOrderBySyntax | undefined) => {
  if (!order) return undefined;
  if (!order.open) return 'Expected "(" after .orderBy.';
  if (!order.field) return 'Expected a Field name inside .orderBy(...).';
  if (order.comma && !order.direction) return 'Expected asc or desc after the ordering Field.';
  if (!order.close) return 'Expected ")" to close .orderBy(...).';
  return undefined;
};

export const consoleLimitStructureDiagnostic = (expression: ConsoleGraphReadSyntax) => {
  if (expression.limit && !expression.limitOpen) return 'Expected "(" after .limit.';
  if (expression.limit && !expression.limitValue) {
    return 'Expected a numeric row limit inside .limit(...).';
  }
  if (expression.limit && !expression.limitClose) return 'Expected ")" to close .limit(...).';
  return undefined;
};

export const consoleTerminalStructureDiagnostic = (expression: ConsoleGraphReadSyntax) => {
  if (!expression.terminal) {
    if (expression.limitClose) {
      return 'Expected .many() after .limit(...).';
    }
    if (expression.orderBy?.close)
      return 'Expected .limit(...), .first(), .one(), or .many() after .orderBy(...).';
    return expression.whereClose
      ? 'Expected .orderBy(...), .limit(...), .first(), .one(), .many(), .count(), or .exists() after the Selection expression.'
      : `Expected .where(...), .orderBy(...), .limit(...), .first(), .one(), .many(), .count(), or .exists() after ${expression.entity?.text}.`;
  }
  if (!expression.terminalOpen || !expression.terminalClose) {
    return `Expected an empty argument list after .${expression.terminal.text}.`;
  }
  return 'The Console expression is invalid.';
};

export const consoleStructureDiagnosticMessage = (syntax: ConsoleDocumentSyntax) => {
  const expression = syntax.expression;
  if (!expression?.entity) return 'Expected an Entity name to begin the Console expression.';
  if (expression.kind === 'operation')
    return expression.operation
      ? 'Expected a complete structured input and closing delimiter.'
      : 'Expected an Operation name.';
  if (expression.kind === 'entity-mutation')
    return `Expected a complete ${expression.action} Command.`;
  for (const step of expression.steps) {
    if (step.kind !== 'filter') continue;
    if (!step.whereOpen) return 'Expected "(" after .where.';
    if (!step.whereClose) return 'Expected ")" to close the Selection expression.';
  }
  return (
    consoleOrderStructureDiagnostic(expression.orderBy) ??
    consoleLimitStructureDiagnostic(expression) ??
    consoleTerminalStructureDiagnostic(expression)
  );
};

export const consoleStructureComplete = (syntax: ConsoleDocumentSyntax) => {
  const expression = syntax.expression;
  if (expression?.kind === 'operation') return Boolean(expression.entity && expression.operation);
  if (expression?.kind === 'entity-mutation')
    return Boolean(
      expression.entity &&
      (expression.action === 'create'
        ? expression.values
        : expression.action === 'update'
          ? (expression.target ||
              expression.steps.some(step => step.kind === 'filter' && step.selection)) &&
            expression.values
          : expression.target ||
            expression.steps.some(step => step.kind === 'filter' && step.selection)),
    );
  return Boolean(
    expression?.entity &&
    expression.steps.every(step => step.kind !== 'filter' || (step.whereOpen && step.whereClose)) &&
    (!expression.orderBy ||
      (expression.orderBy.open &&
        expression.orderBy.field &&
        expression.orderBy.close &&
        (!expression.orderBy.comma || expression.orderBy.direction))) &&
    (!expression.limit ||
      (expression.limitOpen && expression.limitValue && expression.limitClose)) &&
    expression.terminal &&
    expression.terminalOpen &&
    expression.terminalClose,
  );
};

export const firstErrorRange = (tree: Tree): SelectionLanguageRange | undefined => {
  let error: SelectionLanguageRange | undefined;
  tree.iterate({
    enter(node) {
      if (!error && node.type.isError) error = rangeOf(node);
    },
  });
  return error;
};

export const parseConsoleSyntax = (
  document: string,
  dialect: Dialect,
): ConsoleDocumentParseResult => {
  const tree = dialect.parser.parse(document);
  const syntax = consoleSyntaxFromTree(document, tree);
  if (document.trim().length === 0) return { syntax, syntaxDiagnostics: [] };

  const error = firstErrorRange(tree);
  const graphRead = syntax.expression?.kind === 'graph-read' ? syntax.expression : undefined;
  const filters =
    graphRead?.steps.filter((step): step is ConsoleFilterSyntax => step.kind === 'filter') ?? [];
  const invalidStrings = filters.flatMap(filter =>
    invalidStringRanges({
      kind: 'selection-document',
      from: filter.from,
      to: filter.to,
      expression: filter.selection,
    }),
  );
  const syntaxDiagnostics: ConsoleLanguageDiagnostic[] = invalidStrings.map(range => ({
    channel: 'syntax',
    code: 'selection.syntax.invalid',
    message: 'String literals must use valid JSON escaping.',
    ...range,
  }));
  for (const range of invalidStructuredValueRanges(syntax))
    syntaxDiagnostics.push({
      channel: 'syntax',
      code: 'console.syntax.invalid',
      message: 'Structured values must use valid JSON values and escaping.',
      ...range,
    });
  for (const factory of graphRead?.factories ?? [])
    if (factory.error)
      syntaxDiagnostics.push({
        from: factory.from,
        to: factory.to,
        channel: 'syntax',
        code: 'console.syntax.invalid',
        message: factory.error,
      });

  if (error) {
    const filter = filters.find(
      filter =>
        error.from >= (filter.whereOpen?.to ?? filter.where?.to ?? filter.from) &&
        error.to <= (filter.whereClose?.from ?? filter.to),
    );
    const isSelectionError =
      consoleStructureComplete(syntax) &&
      filter?.whereOpen &&
      filter.whereClose &&
      error.from >= filter.whereOpen.to &&
      error.to <= filter.whereClose.from;
    const selectionSyntax: SelectionDocumentSyntax = {
      kind: 'selection-document',
      from: 0,
      to: document.length,
      expression: filter?.selection,
    };
    syntaxDiagnostics.unshift({
      channel: 'syntax',
      code: isSelectionError ? 'selection.syntax.invalid' : 'console.syntax.invalid',
      message: isSelectionError
        ? syntaxDiagnosticMessage(document, selectionSyntax)
        : dialect.syntaxError(document, syntax),
      ...error,
    });
  }

  return { syntax, syntaxDiagnostics };
};
