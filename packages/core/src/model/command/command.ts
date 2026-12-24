import type { AnyEntityDefinition } from '../entity/definition.js';
import type { InferEntityMutationRecord } from '../entity/field.js';
import type { EntityRef } from '../entity/ref/model.js';
import type { SelectionExpression } from '../query/selection-ast.js';

type EntityMutationFieldName<TEntity extends AnyEntityDefinition> = keyof InferEntityMutationRecord<
  TEntity['fields']
> &
  string;

export type GraphCommandOperation = 'insert' | 'insert_many' | 'upsert' | 'update' | 'delete';

export type GraphUpsertOptions<TEntity extends AnyEntityDefinition = AnyEntityDefinition> = {
  conflictOn: readonly EntityMutationFieldName<TEntity>[];
  strategy: 'ignore' | 'merge';
};

export type GraphCommandSpec<
  TEntity extends AnyEntityDefinition = AnyEntityDefinition,
  TPayload = unknown,
  TResult = void,
> = {
  kind: 'command';
  name?: string;
  operation: GraphCommandOperation;
  root: TEntity;
  selection: SelectionExpression;
  payload?: TPayload;
  upsert?: GraphUpsertOptions<TEntity>;
  returning?: readonly EntityMutationFieldName<TEntity>[];
  cardinality?: 'one' | 'many';
  authorization?: {
    target: EntityRef;
    scope: Extract<SelectionExpression, { kind: 'relation-image' }>;
  };
};

export class GraphCommand<TEntity extends AnyEntityDefinition, TPayload = unknown, TResult = void> {
  constructor(protected readonly spec: GraphCommandSpec<TEntity, TPayload, TResult>) {}

  named(name: string): this {
    return new GraphCommand({
      ...this.spec,
      name,
    }) as this;
  }

  build(): GraphCommandSpec<TEntity, TPayload, TResult> {
    return this.spec;
  }

  pipe<TValue>(fn: (command: this) => TValue): TValue {
    return fn(this);
  }
}
