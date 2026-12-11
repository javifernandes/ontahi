import type { Effect } from 'effect';

import {
  graphSchema,
  type GraphSchemaFields,
  type GraphSchemaLike,
  type InferGraphSchemaValue,
} from '../../data-graph/definitions.js';
import { attachOperationInputSchema } from '../../data-graph/operation-input.js';
import { hasOwn } from '../../value/object.js';
import type { DomainOperationMetadata } from '../query/graph-api.js';
import type {
  DomainOperationDeclaration,
  DomainOperationRun,
  HydratedOperationInput,
  OperationSchema,
} from '../server/domain-operations.js';

import { assertSupportedExistingOperationRefs, hasExistingOperationRefs } from './ref.js';

const EmptyInputSchema = graphSchema.object({});

/** Author an immediate Effect operation with the handler input inferred from its schema. */
export const defineOperation = <TSchema extends GraphSchemaLike, A, E>(operation: {
  input: TSchema;
  run: (input: HydratedOperationInput<InferGraphSchemaValue<TSchema>>) => Effect.Effect<A, E>;
}) => defineDomainOperationImplementation(operation);

export const defineDomainOperationImplementation = (
  operation: Omit<DomainOperationDeclaration<any, any, any, any>, 'kind' | 'run' | 'input'> & {
    input?: OperationSchema<any> | GraphSchemaFields;
    run?: DomainOperationRun<any, any, any, any>;
  },
  onSelect?: (implementation: { id: string; kind?: string }) => void,
) => {
  const authoredInput = operation.input ?? EmptyInputSchema;
  const input =
    typeof authoredInput.kind === 'string'
      ? (authoredInput as OperationSchema<any>)
      : graphSchema.object(authoredInput as GraphSchemaFields);
  assertSupportedExistingOperationRefs(input);
  if (operation.durable && hasExistingOperationRefs(input)) {
    throw new Error(
      'Durable Domain Operations cannot use graphSchema.existingRef(...) until deferred resolution lifecycle semantics are defined.',
    );
  }
  if (operation.durable && operation.execution?.atomicity === 'required') {
    throw new Error('Durable Domain Operations cannot require one Data Graph atomic boundary.');
  }
  if (operation.run && operation.implementations) {
    throw new Error('Domain Operations cannot declare both run and implementations.');
  }
  if (operation.dispatch && !operation.implementations) {
    throw new Error('Domain Operations cannot declare dispatch without implementations.');
  }
  if (operation.implementations && !operation.dispatch) {
    throw new Error('Domain Operations must declare dispatch when implementations are declared.');
  }
  const selectedImplementation =
    operation.dispatch && 'use' in operation.dispatch ? operation.dispatch.use : undefined;
  const implementation =
    operation.implementations && selectedImplementation !== undefined
      ? operation.implementations[selectedImplementation]
      : undefined;
  if (
    operation.implementations &&
    selectedImplementation !== undefined &&
    !hasOwn(operation.implementations, selectedImplementation)
  ) {
    throw new Error(
      `Domain Operation dispatch selects unknown implementation "${selectedImplementation}".`,
    );
  }
  const environmentBinding =
    operation.dispatch && 'binding' in operation.dispatch ? operation.dispatch : undefined;
  if (!operation.run && !implementation && !environmentBinding) {
    throw new Error('Domain Operations must declare run or implementations with dispatch.');
  }
  const run = implementation
    ? (input: unknown) => {
        onSelect?.({
          id: selectedImplementation!,
          ...(implementation.kind ? { kind: implementation.kind } : {}),
        });
        return implementation.run(input);
      }
    : (operation.run ??
      (() => {
        throw new Error(
          `Domain Operation implementation binding "${environmentBinding!.binding}" has not been resolved by an Ontahi application environment.`,
        );
      }));

  const { implementation: _authoredImplementation, ...authoredOperation } =
    operation as typeof operation & {
      implementation?: DomainOperationMetadata['implementation'];
    };
  return {
    kind: 'domain-operation' as const,
    authority: 'server' as const,
    ...authoredOperation,
    run,
    ...(implementation
      ? {
          implementation: {
            selected: selectedImplementation!,
            ...(implementation.kind ? { kind: implementation.kind } : {}),
            selection: { kind: 'static' as const },
          },
        }
      : {}),
    input: attachOperationInputSchema(input),
  };
};
