import { Effect } from 'effect';

import {
  graphSchema,
  type GraphSchemaDefinition,
  type GraphSchemaFields,
  type InferGraphSchemaValue,
} from '../../../data-graph/definitions.js';
import type { InferGraphSchemaFields } from '../../../model/schema/definition.js';
import type { JsonValue } from '../../../value/json.js';
import type {
  DefineDomainOperation,
  DomainOperationDeclaration,
  DomainOperationRun,
  HydratedOperationInput,
} from '../domain-operations.js';
import { createOperationFailure } from '../failures.js';
import type { OperationFailure } from '../operation/types.js';

import type { ModelProvider } from './interpretation.js';
import { modelOperation, type ModelOperationExecutionFailure } from './operation-executor.js';

type ModelProviderUnavailable = OperationFailure<'model_provider_unavailable'>;

type ModelDomainOperationOptions<
  TFields extends GraphSchemaFields,
  TOutput extends GraphSchemaDefinition,
  TContext extends JsonValue,
  TFailure extends OperationFailure,
> = Pick<
  DomainOperationDeclaration<
    InferGraphSchemaFields<TFields>,
    InferGraphSchemaValue<TOutput>,
    TFailure
  >,
  'description' | 'receiver' | 'authority' | 'exposure' | 'bridge'
> & {
  input: TFields;
  output: TOutput;
  instructions: string;
  context: (
    input: NoInfer<HydratedOperationInput<InferGraphSchemaFields<TFields>>>,
  ) => Effect.Effect<TContext, TFailure>;
  validate?: (
    output: NoInfer<InferGraphSchemaValue<TOutput>>,
    context: NoInfer<TContext>,
    input: NoInfer<HydratedOperationInput<InferGraphSchemaFields<TFields>>>,
  ) => Effect.Effect<NoInfer<InferGraphSchemaValue<TOutput>>, TFailure>;
  fallback?: (args: {
    input: NoInfer<HydratedOperationInput<InferGraphSchemaFields<TFields>>>;
    context: NoInfer<TContext>;
  }) => NoInfer<InferGraphSchemaValue<TOutput>>;
};

export const createEntityOperationAuthor = (
  define: DefineDomainOperation,
  provider: ModelProvider | undefined,
) => {
  // The declaration key becomes known only after the entity's operations callback returns.
  const binders = new WeakMap<object, (id: string) => DomainOperationRun<any, any, any>>();
  const model = <
    TFields extends GraphSchemaFields,
    TOutput extends GraphSchemaDefinition,
    TContext extends JsonValue,
    TFailure extends OperationFailure = never,
  >({
    input,
    output,
    instructions,
    context,
    validate,
    fallback,
    ...metadata
  }: ModelDomainOperationOptions<TFields, TOutput, TContext, TFailure>) => {
    type Input = InferGraphSchemaFields<TFields>;
    type HydratedInput = HydratedOperationInput<Input>;
    type Result = InferGraphSchemaValue<TOutput>;
    type Failure = TFailure | ModelOperationExecutionFailure | ModelProviderUnavailable;
    const inputSchema = graphSchema.object(input);
    const declaration = define<Input, Result, Failure, never, TOutput>({
      ...metadata,
      input: inputSchema,
      output,
      run: () => {
        throw new Error('Model operation must be bound to an entity before execution.');
      },
    });
    binders.set(declaration, id => {
      const run: (input: HydratedInput) => Effect.Effect<Result, Failure> = provider
        ? modelOperation<HydratedInput, TOutput, TContext, TFailure, TFailure, Result>({
            provider,
            operation: { id, description: metadata.description, input: inputSchema, output },
            instructions,
            context,
            validate,
          })
        : fallback
          ? input => Effect.map(context(input), bounded => fallback({ input, context: bounded }))
          : () =>
              Effect.fail(
                createOperationFailure(
                  'model_provider_unavailable',
                  `No model provider configured for ${id}.`,
                ),
              );
      return run;
    });
    return declaration;
  };

  return {
    operation: new Proxy(define, {
      get: (target, property, receiver) =>
        property === 'model' ? model : Reflect.get(target, property, receiver),
    }) as DefineDomainOperation & { model: typeof model },
    bind: <TDeclaration extends object>(id: string, declaration: TDeclaration): TDeclaration => {
      const bind = binders.get(declaration);
      return bind ? { ...declaration, run: bind(id) } : declaration;
    },
  };
};
