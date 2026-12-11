import { Effect } from 'effect';

import type { EntityRefInputResolutionScope } from '../../computation/entity-reference/input-normalization.js';
import type { GraphSchemaLike } from '../../data-graph/definitions.js';
import type { DataGraphRuntime } from '../../data-graph/runtime.js';
import { Selection } from '../../data-graph/selection-value.js';
import type { EntityRef } from '../../model/entity/ref/model.js';
import type { RecursiveEntityViewDefinition } from '../../model/query/view.js';
import {
  hydrateSchemaNativeOperationRefs as hydrate,
  materializeExistingOperationRefs as materialize,
  type DefaultOperationRefResolver,
} from '../operation/ref.js';

import { getRequiredDataGraphRuntime } from './data-graph.js';
import { createPersistenceFailedError, isOperationRuntimeError } from './failures.js';

export {
  assertSupportedExistingOperationRefs,
  hasExistingOperationRefs,
} from '../operation/ref.js';

const bindViewRead = (ref: EntityRef) =>
  Object.defineProperty(ref, 'read', {
    value: <TView extends RecursiveEntityViewDefinition<any, any, any>>(view: TView) =>
      Effect.suspend(() =>
        getRequiredDataGraphRuntime<DataGraphRuntime<unknown>>()
          .get(Selection.references(view.entity, [ref]).toQuery().as(view), undefined)
          .pipe(
            Effect.mapError(cause =>
              isOperationRuntimeError(cause)
                ? cause
                : createPersistenceFailedError({
                    message: 'The referenced entity could not be read.',
                    logMessage: 'Failed to read a view from an operation reference.',
                    cause,
                  }),
            ),
          ),
      ),
  });

export const hydrateSchemaNativeOperationRefs = <TInput extends object>(
  schema: GraphSchemaLike,
  input: TInput,
  defaultResolver: DefaultOperationRefResolver,
  scope?: EntityRefInputResolutionScope,
) => hydrate(schema, input, defaultResolver, scope, bindViewRead);

export const materializeExistingOperationRefs = <TInput extends object>(
  schema: GraphSchemaLike,
  input: TInput,
  defaultResolver: DefaultOperationRefResolver,
  scope?: EntityRefInputResolutionScope,
) => materialize(schema, input, defaultResolver, scope, bindViewRead);
