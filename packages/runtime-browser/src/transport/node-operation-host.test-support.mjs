import { DatabaseSync } from 'node:sqlite';

import { field, graphSchema, mutateEntity, query } from '@ontahi/core';
import { entity } from '@ontahi/core/entity';
import { defineOperation, failOperation } from '@ontahi/core/runtime/operation-host';
import {
  createRuntimeProtocolDispatcher,
  withRuntimeProtocolMetadata,
} from '@ontahi/core/runtime/protocol';
import {
  createDataGraphArchitectureAdapter,
  defineDomainOperationsForEntity,
  invokeServerDomainOperation,
  ontahi,
} from '@ontahi/core/runtime/server';
import { createSqliteDataGraphStorage } from '@ontahi/sqlite/data-graph';
import { Effect } from 'effect';

export const Submission = entity({
  name: 'Submission',
  fields: {
    id: field.id(),
    answer: field.string(),
    grade: field.string(),
  },
});

export const evaluationId = 'Submission.evaluate';
export const submissionId = 'Submission.submit';

const evaluateSubmission = graph =>
  defineOperation({
    input: graphSchema.object({ submission: graphSchema.existingRef(Submission) }),
    run: ({ submission }) =>
      Effect.gen(function* () {
        const grade = submission.answer.trim().toLowerCase() === 'paris' ? 'correct' : 'incorrect';
        yield* graph.runEntityMutationCommand(
          mutateEntity(Submission).update(submission.ref, { grade }),
        );
        return { grade };
      }),
  });

export const openSubmissionGraph = filename => {
  const database = new DatabaseSync(filename);
  const storage = createSqliteDataGraphStorage({ database });
  const app = ontahi({ storage, entities: [Submission] });
  return {
    graph: storage.createRuntime(),
    read: () => app.graph.read(query(Submission).orderBy(row => row.id.asc())),
    close: () => database.close(),
  };
};

export const createEvaluationReceiver = ({
  graph,
  onInvoke = () => {},
  admitEvaluation = true,
  invokeEvaluation,
  runtimeId,
}) => {
  const architecture = createDataGraphArchitectureAdapter({ createRuntime: () => graph });
  const operations = defineDomainOperationsForEntity(
    Submission,
    {
      evaluate: { ...evaluateSubmission(graph), concerns: [architecture.withRuntime()] },
      ...(invokeEvaluation
        ? {
            submit: defineOperation({
              input: graphSchema.object({ submission: graphSchema.ref(Submission) }),
              run: ({ submission }) =>
                Effect.gen(function* () {
                  const result = yield* Effect.tryPromise({
                    try: () => invokeEvaluation(submission),
                    catch: cause => cause,
                  }).pipe(
                    Effect.catchAll(cause =>
                      failOperation(
                        'evaluation_unavailable',
                        cause instanceof Error ? cause.message : 'Evaluation unavailable',
                      ),
                    ),
                  );
                  if (!result.ok)
                    return yield* failOperation('evaluation_rejected', result.message);
                  return result.value;
                }),
            }),
          }
        : {}),
    },
    { exposure: 'server-only', layer: 'node-message-port-proof' },
  );
  return createRuntimeProtocolDispatcher({
    projectPlacement: placement => placement,
    handlers: {
      operation: async (request, context) => {
        const operation =
          request.operationId === evaluationId
            ? operations.evaluate
            : request.operationId === submissionId
              ? operations.submit
              : undefined;
        if (request.kind !== 'invoke' || !operation)
          return {
            kind: 'invocation-result',
            result: { ok: false, message: 'Operation unavailable' },
          };
        if (request.operationId === evaluationId && !admitEvaluation)
          return {
            kind: 'invocation-result',
            result: { ok: false, message: 'Evaluation denied by receiver' },
          };
        await onInvoke({ operationId: request.operationId, requestId: context?.requestId });
        const body = {
          kind: 'invocation-result',
          result: await invokeServerDomainOperation(operation, request.input ?? {}),
        };
        return runtimeId
          ? withRuntimeProtocolMetadata(body, {
              placement: {
                observedRuntimeId: runtimeId,
                ...(context?.decisions?.length ? { decisions: context.decisions } : {}),
              },
            })
          : body;
      },
    },
  });
};
