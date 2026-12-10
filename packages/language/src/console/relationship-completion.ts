import type { GraphSchemaDescriptor, GraphSchemaObjectDescriptor } from '@ontahi/core';

import type {
  ConsoleGraphReadSyntax,
  ConsoleLanguageApplicationReflection,
  ConsoleLanguageCompletionItem,
  ConsoleLanguageCompletionResult,
} from '../model/contracts.js';

import { completionWordRange } from './completion.js';
import { completeStructuredInput } from './structured-value.js';

const placeholder = (descriptor: GraphSchemaDescriptor): unknown => {
  if (descriptor.kind === 'scalar') {
    if (descriptor.type === 'number') return 0;
    if (descriptor.type === 'boolean') return false;
    return descriptor.type === 'enum' ? (descriptor.enumValues?.[0] ?? '') : '';
  }
  if (descriptor.kind === 'entity-ref') return {};
  if ('item' in descriptor && descriptor.item) return placeholder(descriptor.item);
  return null;
};

const locatorApply = (descriptor: GraphSchemaObjectDescriptor) =>
  `{ ${Object.entries(descriptor.fields)
    .map(([name, field]) => `${name}: ${JSON.stringify(placeholder(field))}`)
    .join(', ')} }`;

const locatorItem = (
  entityName: string,
  descriptor: GraphSchemaObjectDescriptor,
): ConsoleLanguageCompletionItem => {
  const apply = locatorApply(descriptor);
  const quote = apply.indexOf('""');
  return {
    label: '{…}',
    apply,
    ...(quote < 0 ? {} : { cursorOffset: quote + 1 }),
    kind: 'punctuation',
    detail: `${entityName} locator`,
  };
};

export const completeRelationshipCommand = (
  document: string,
  position: number,
  expression: ConsoleGraphReadSyntax | undefined,
  application: ConsoleLanguageApplicationReflection,
): ConsoleLanguageCompletionResult | undefined => {
  const action = /^\s*(attach|detach|move)\b/.exec(document)?.[1] as
    | 'attach'
    | 'detach'
    | 'move'
    | undefined;
  const chained =
    /^\s*\w+\s*\.\s*ref\s*\(/.test(document) && expression?.kind === 'relationship-command';
  if (!action && !chained) return undefined;
  const range = completionWordRange(document, position);
  const prefix = document.slice(range.from, position);
  const result = (items: readonly ConsoleLanguageCompletionItem[]) => ({
    ...range,
    items: items.filter(item => item.label.startsWith(prefix)),
  });
  const eligible = (application.commands ?? []).flatMap(command =>
    (command.relationshipAffordances ?? [])
      .filter(affordance =>
        action === 'move' || chained
          ? affordance.relationKind === 'ordered' && affordance.actions.includes('move')
          : affordance.actions.some(
              candidate => candidate === (action === 'attach' ? 'link' : 'unlink'),
            ),
      )
      .map(affordance => ({ command, affordance })),
  );
  const syntax = expression?.kind === 'relationship-command' ? expression : undefined;
  if (!syntax?.entity) {
    return result(
      [...new Set(eligible.map(({ command }) => command.entityName))].map(name => ({
        label: name,
        apply: `${name} `,
        kind: 'entity' as const,
        detail: 'Relationship source Entity',
      })),
    );
  }
  const candidates = eligible.filter(({ command }) => command.entityName === syntax.entity?.text);
  if (!syntax.source)
    return result(
      candidates[0]
        ? [
            locatorItem(
              candidates[0].affordance.source.entityName,
              candidates[0].affordance.source.locator,
            ),
          ]
        : [],
    );
  const sourceCompletion = candidates[0]
    ? completeStructuredInput(
        document,
        position,
        syntax.source.from,
        candidates[0].affordance.source.locator,
        candidates[0].affordance.source.entityName,
      )
    : undefined;
  if (position <= syntax.source.to && sourceCompletion) return sourceCompletion;
  if (!syntax.relation)
    return result(
      candidates.map(({ affordance }) => ({
        label:
          affordance.relationKind === 'direct'
            ? affordance.relation.fieldName
            : affordance.relation.relationName,
        apply: `${affordance.relationKind === 'direct' ? affordance.relation.fieldName : affordance.relation.relationName} `,
        kind: 'member' as const,
        detail: `${affordance.relationKind} Relationship`,
      })),
    );
  const selected = candidates.find(({ affordance }) =>
    affordance.relationKind === 'direct'
      ? affordance.relation.fieldName === syntax.relation?.text
      : affordance.relation.relationName === syntax.relation?.text,
  )?.affordance;
  if (!selected) return result([]);
  const scoped = (completion: ConsoleLanguageCompletionResult | undefined) => {
    if (!completion?.referenceValue || selected.relationKind !== 'ordered') return completion;
    const locator = syntax.sourceValue;
    const relationScope = {
      entityName: selected.source.entityName,
      relationName: selected.relation.relationName,
      locator: locator as Record<string, unknown>,
    };
    return locator && typeof locator === 'object'
      ? { ...completion, referenceValue: { ...completion.referenceValue, relationScope } }
      : result([]);
  };
  const endpoint = selected.relationKind === 'ordered' ? selected.member : selected.target;
  const endpointItem = () => {
    if (!chained)
      return {
        label: endpoint.entityName,
        apply: `${endpoint.entityName} `,
        kind: 'entity' as const,
        detail: 'Relationship target Entity',
      };
    const locator = locatorItem(endpoint.entityName, endpoint.locator);
    const ref = `${endpoint.entityName}.ref(`;
    return {
      ...locator,
      label: endpoint.entityName,
      apply: `${ref}${locator.apply})`,
      cursorOffset: ref.length + (locator.cursorOffset ?? locator.apply.length),
      kind: 'entity' as const,
    };
  };
  if (!syntax.endpointEntity) return result([endpointItem()]);
  if (!syntax.endpoint) return result([locatorItem(endpoint.entityName, endpoint.locator)]);
  const endpointCompletion = completeStructuredInput(
    document,
    position,
    syntax.endpoint.from,
    endpoint.locator,
    endpoint.entityName,
  );
  if (position <= syntax.endpoint.to && endpointCompletion) return scoped(endpointCompletion);
  if (chained) {
    const placement = /^\s*\)\s*,\s*\{\s*at\s*:\s*/.exec(
      document.slice(syntax.endpoint.to, position),
    );
    if (placement) {
      const from = syntax.endpoint.to + placement[0].length;
      const token = /^(?:"(?:[^"\\]|\\.)*"?|\w+)/.exec(document.slice(from))?.[0] ?? '';
      const prefix = document.slice(from, position).replace(/^"/, '');
      return {
        from,
        to: from + token.length,
        items: ['start', 'end']
          .filter(value => value.startsWith(prefix))
          .map(value => ({
            label: value,
            apply: JSON.stringify(value),
            kind: 'value' as const,
            detail: 'Move placement',
          })),
      };
    }
  }
  if (chained && !syntax.placement)
    return result([
      { label: 'before', apply: 'before: ', kind: 'keyword', detail: 'Place before a member' },
      { label: 'after', apply: 'after: ', kind: 'keyword', detail: 'Place after a member' },
      { label: 'at: "start"', apply: 'at: "start"', kind: 'keyword', detail: 'Place first' },
      { label: 'at: "end"', apply: 'at: "end"', kind: 'keyword', detail: 'Place last' },
    ]);
  if (action !== 'move' && !chained) return result([]);
  if (!syntax.placement)
    return result([
      { label: 'before', apply: 'before ', kind: 'keyword', detail: 'Place before a member' },
      { label: 'after', apply: 'after ', kind: 'keyword', detail: 'Place after a member' },
      { label: 'at start', apply: 'at start', kind: 'keyword', detail: 'Place first' },
      { label: 'at end', apply: 'at end', kind: 'keyword', detail: 'Place last' },
    ]);
  if (syntax.placement === 'start' || syntax.placement === 'end') return result([]);
  if (!syntax.anchorEntity && chained) return result([endpointItem()]);
  if (!syntax.anchorEntity)
    return result([
      {
        label: endpoint.entityName,
        apply: `${endpoint.entityName} `,
        kind: 'entity',
        detail: 'Ordered anchor Entity',
      },
    ]);
  if (!syntax.anchor) return result([locatorItem(endpoint.entityName, endpoint.locator)]);
  const anchorCompletion = completeStructuredInput(
    document,
    position,
    syntax.anchor.from,
    endpoint.locator,
    endpoint.entityName,
  );
  return position <= syntax.anchor.to && anchorCompletion ? scoped(anchorCompletion) : result([]);
};
