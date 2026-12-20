import { field, graphSchema, query } from '@ontahi/core';
import {
  defineDomainOperationImplementation,
  defineTaskExecution,
  defineTaskExecutionStep,
  toTaskFailure,
} from '@ontahi/core/runtime/operation-host';
import {
  createBrowserApplicationHost,
  createIndexedDbEntityTasks,
  retryIndexedDbGraphConflict,
} from '@ontahi/runtime-browser';
import { Effect, Stream } from 'effect';

import { gratitudeOperations, gratitudesOn } from '../entities/gratitude.js';
import { JournalSummary, publishJournalSummary } from '../entities/summary.js';
import { tagOperations } from '../entities/tag.js';
import { journalEntities } from '../storage/journal-model.js';

const entities = [...journalEntities, { definition: JournalSummary }];

type JournalApplicationOptions = Parameters<typeof createBrowserApplicationHost>[0];
type JournalGraph = NonNullable<JournalApplicationOptions['graphRuntime']>;
type PublishSummary = (
  input: Parameters<typeof publishJournalSummary>[1],
) => Effect.Effect<unknown, unknown>;

const summaryOperation = (
  graphRuntime: Pick<JournalGraph, 'count'>,
  delayMs: number,
  publish: PublishSummary,
) => {
  type SummaryInput = { date: string };
  type SummaryState = { step: 'count'; delayMs: number } | { step: 'publish'; entryCount: number };
  return defineDomainOperationImplementation({
    input: graphSchema.object({ date: field.string() }),
    durable: {
      runtime: 'in-process',
      subject: ({ date }: SummaryInput) => ({ type: 'JournalDate', id: date }),
      execution: defineTaskExecution<SummaryInput, SummaryState, number>({
        initial: () => ({ step: 'count', delayMs }),
        steps: {
          count: defineTaskExecutionStep({
            run: ({ input, state: checkpoint }) => {
              if (checkpoint.step !== 'count') return Effect.dieMessage('Missing Journal schedule');
              return graphRuntime.count(gratitudesOn(input.date), undefined).pipe(
                Effect.mapError(toTaskFailure),
                Effect.map(entryCount => {
                  const state = { step: 'publish', entryCount } as const;
                  return checkpoint.delayMs > 0
                    ? {
                        kind: 'timer',
                        state,
                        dueAt: new Date(Date.now() + checkpoint.delayMs).toISOString(),
                      }
                    : { kind: 'continue', state };
                }),
              );
            },
          }),
          publish: defineTaskExecutionStep({
            run: ({ input, state, context }) => {
              if (state.step !== 'publish')
                return Effect.dieMessage('Missing Journal summary count');
              return publish({
                id: context.runId,
                date: input.date,
                entryCount: state.entryCount,
              }).pipe(
                Effect.mapError(toTaskFailure),
                Effect.as({ kind: 'complete', result: state.entryCount } as const),
              );
            },
          }),
        },
      }),
    },
    run: () => Effect.dieMessage('Expected Journal summary checkpoint execution'),
  });
};

export const createEntityJournalApplication = (
  options: Pick<JournalApplicationOptions, 'durableTasks'> & { graphRuntime: JournalGraph },
  delayMs: number,
  publish: PublishSummary,
) =>
  createBrowserApplicationHost({
    ...options,
    entities,
    bind: ({ graph }) => ({
      Gratitude: gratitudeOperations(graph),
      Tag: tagOperations(graph),
      JournalSummary: { generate: summaryOperation(options.graphRuntime, delayMs, publish) },
    }),
  });

export const createEntityJournalHost = async (signal: AbortSignal, delayMs: number) => {
  const binding = createIndexedDbEntityTasks({
    namespace: 'ontahi.gratitude-journal.entities',
    entities: entities.map(({ definition }) => definition),
    tasks: [],
  });
  const graphRuntime = binding.storage.createRuntime();
  const host = await createEntityJournalApplication(
    { graphRuntime, durableTasks: binding },
    delayMs,
    input =>
      binding
        .transaction(({ graph }) => publishJournalSummary(graph, input))
        .pipe(retryIndexedDbGraphConflict),
  );
  const reportError = (error: unknown) => {
    if (!signal.aborted) console.error('No se pudo completar el resumen del diario.', error);
  };
  void Effect.runPromise(binding.runWorker({ pollIntervalMs: 100 }), { signal }).catch(reportError);

  return {
    dispatch: host.dispatch,
    onSummariesChanged: (refresh: () => void) => {
      void Effect.runPromise(
        host.observe(query(JournalSummary), undefined).pipe(
          Stream.map(summaries => JSON.stringify(summaries)),
          Stream.changes,
          Stream.runForEach(() => Effect.sync(refresh)),
        ),
        { signal },
      ).catch(reportError);
    },
  };
};
