import { createHash } from 'node:crypto';

import { Effect } from 'effect';

import type { DurableExternalEffectMetadata } from '../../../model/operation/definition.js';
import {
  cloneJson,
  isJsonValue,
  stringifyCanonicalJson,
  type JsonValue,
} from '../../../value/json.js';

import { reconcileTaskEffect, type TaskEffectLookup } from './reconcile-task-effect.js';
import type { TaskFailure, TaskRunIdentity } from './types.js';

type PreparedReconcilableEffect<TInput extends JsonValue> = {
  effectId?: string;
  externalReference: string;
  input: TInput;
  inputDigest: string;
};

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

/** Persist the prepared checkpoint before running a lookup or sending a write. */
const reconcilable = <TInput extends JsonValue, TResult>({
  id,
  lookup,
  execute,
}: {
  id?: string;
  /** Return found only for a result that matches the reference and expected input. */
  lookup: (
    input: TInput,
    externalReference: string,
  ) => Effect.Effect<TaskEffectLookup<TResult>, TaskFailure>;
  execute: (input: TInput, externalReference: string) => Effect.Effect<TResult, TaskFailure>;
}) => {
  const metadata: DurableExternalEffectMetadata = {
    ...(id === undefined ? {} : { id }),
    replay: 'external-reference-reconciliation',
  };

  return {
    metadata,
    prepare: (
      run: TaskRunIdentity,
      occurrence: string,
      input: TInput,
    ): PreparedReconcilableEffect<TInput> => ({
      ...(id === undefined ? {} : { effectId: id }),
      externalReference: digest(JSON.stringify([run.taskId, run.runId, id, occurrence])),
      input: cloneJson(input),
      inputDigest: digest(stringifyCanonicalJson(input)),
    }),
    run: (prepared: PreparedReconcilableEffect<TInput>): Effect.Effect<TResult, TaskFailure> =>
      Effect.gen(function* () {
        if (
          prepared.effectId !== id ||
          !/^[a-f0-9]{64}$/.test(prepared.externalReference) ||
          !isJsonValue(prepared.input)
        ) {
          return yield* Effect.fail({
            reason: 'task_effect_checkpoint_invalid',
            message: 'Checkpoint does not match the declared effect.',
          });
        }
        const serialized = stringifyCanonicalJson(prepared.input);
        if (prepared.inputDigest !== digest(serialized)) {
          return yield* Effect.fail({
            reason: 'task_effect_checkpoint_invalid',
            message: 'Checkpoint input does not match the prepared effect.',
          });
        }
        const input = () => JSON.parse(serialized) as TInput;
        const reference = prepared.externalReference;
        return yield* reconcileTaskEffect(
          () => lookup(input(), reference),
          () => execute(input(), reference),
        );
      }),
  };
};

export const effect = { reconcilable };
export type { TaskEffectLookup } from './reconcile-task-effect.js';
