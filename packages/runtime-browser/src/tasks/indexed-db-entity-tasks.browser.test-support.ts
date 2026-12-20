import { entity, field, mutateEntity, query } from '@ontahi/core';
import {
  deferredTaskRuntimeName,
  defineTask,
  defineTaskExecution,
  defineTaskExecutionStep,
  type TaskRunIdentity,
} from '@ontahi/core/runtime/operation-host';
import { Deferred, Effect } from 'effect';

import { createIndexedDbEntityTasks } from '../index.js';

const Report = entity('IndexedDbReport', { id: field.id(), title: field.string() });
const reports = mutateEntity(Report);

export const mount = async (namespace: string, host: string, leaseMs = 10) => {
  let now = 100;
  let prepared = 0;
  const entered = await Effect.runPromise(Deferred.make<void>());
  const release = await Effect.runPromise(Deferred.make<void>());

  type State = { step: 'prepare' } | { step: 'finish'; draft: string };
  type ReportInput = { title: string; dueAt?: string; approval?: boolean };
  const task = defineTask<ReportInput, string>({
    id: 'IndexedDbReport.prepare',
    run: () => Effect.dieMessage('Expected checkpoint execution'),
    execution: defineTaskExecution<ReportInput, State, string>({
      initial: () => ({ step: 'prepare' }),
      steps: {
        prepare: defineTaskExecutionStep({
          run: ({ input }) =>
            Effect.sync(() => {
              prepared += 1;
              const state = { step: 'finish', draft: input.title.toUpperCase() } as const;
              if (input.approval)
                return {
                  kind: 'interaction',
                  state,
                  interaction: {
                    id: 'report-approval',
                    prompt: 'Approve this report?',
                    proposal: { id: 'report', summary: 'Publish the saved draft', requests: [{}] },
                  },
                };
              return input.dueAt === undefined
                ? { kind: 'continue', state }
                : { kind: 'timer', state, dueAt: input.dueAt };
            }),
        }),
        finish: defineTaskExecutionStep({
          run: ({ state, response }) =>
            Effect.gen(function* () {
              if (state.step !== 'finish') return yield* Effect.dieMessage('Missing draft');
              yield* Deferred.succeed(entered, undefined);
              yield* Deferred.await(release);
              return {
                kind: 'complete',
                result:
                  response && 'decision' in response
                    ? `${response.decision}: ${state.draft}`
                    : `${host}: ${state.draft}`,
              };
            }),
        }),
      },
    }),
  });
  const binding = createIndexedDbEntityTasks({
    namespace,
    tasks: [task],
    entities: [Report],
    leaseMs,
    now: () => now,
  });
  const graph = binding.storage.createRuntime();
  const staged = await Effect.runPromise(Deferred.make<void>());
  const publish = await Effect.runPromise(Deferred.make<void>());
  let revisionAttempt: Promise<string | undefined> | undefined;
  let attempt: Promise<unknown> | undefined;
  return {
    stageReport: () => {
      revisionAttempt = Effect.runPromise(
        graph
          .transaction(runtime =>
            Effect.gen(function* () {
              yield* runtime.runEntityMutationCommand(
                reports.create({ id: 'stale', title: 'Stale' }),
              );
              yield* Deferred.succeed(staged, undefined);
              yield* Deferred.await(publish);
            }),
          )
          .pipe(Effect.match({ onFailure: error => error.message, onSuccess: () => undefined })),
      );
      return Promise.race([
        Effect.runPromise(Deferred.await(staged).pipe(Effect.timeout('5 seconds'))),
        revisionAttempt.then(error => {
          throw new Error(`Transaction exited before staging its write: ${error}`);
        }),
      ]);
    },
    commitStagedReport: async () => {
      await Effect.runPromise(Deferred.succeed(publish, undefined));
      return revisionAttempt;
    },
    writeReport: () =>
      Effect.runPromise(
        graph.runEntityMutationCommand(reports.create({ id: 'winner', title: 'Committed' })),
      ),
    readReports: () => Effect.runPromise(graph.run(query(Report), undefined)),
    setClock: (ms: number) => {
      now = ms;
    },
    start: async (dueAt?: string, approval = false) => {
      const ref = { taskId: task.id, runId: crypto.randomUUID() };
      const input = { title: 'Report', dueAt, approval };
      await Effect.runPromise(
        binding.taskStorage.create({
          ...ref,
          input,
          trigger: { cause: 'user_request', actor: { kind: 'user', id: 'report-owner' } },
          runtime: { name: deferredTaskRuntimeName },
          checkpoint: { version: 1, state: task.execution!.initial(input) },
        }),
      );
      return ref;
    },
    beginWorker: () => {
      const worker = Effect.runPromise(binding.runWorker({ pollIntervalMs: 20 }));
      return Promise.race([
        Effect.runPromise(Deferred.await(entered).pipe(Effect.timeout('10 seconds'))),
        worker,
      ]);
    },
    lease: (ref: TaskRunIdentity) =>
      Effect.runPromise(
        graph.get(
          query(binding.entity).where(row => row.id.eq(JSON.stringify([ref.taskId, ref.runId]))),
          undefined,
        ),
      ).then(row => row && { owner: row.owner, epoch: row.epoch, leaseUntil: row.leaseUntil }),
    begin: (ref: TaskRunIdentity) => {
      attempt = Effect.runPromise(
        binding.runCheckpoint(ref).pipe(
          Effect.match({
            onFailure: failure => ({ ok: false, reason: failure.reason }),
            onSuccess: executed => ({ ok: true, executed }),
          }),
        ),
      );
      return Promise.race([
        Effect.runPromise(Deferred.await(entered).pipe(Effect.timeout('5 seconds'))),
        attempt.then(result => {
          throw new Error(
            `Worker exited before running the saved checkpoint: ${JSON.stringify(result)}`,
          );
        }),
      ]);
    },
    finish: async () => {
      await Effect.runPromise(Deferred.succeed(release, undefined));
      return attempt;
    },
    respond: (ref: TaskRunIdentity, decision: 'approve' | 'reject', id = 'report-owner') =>
      Effect.runPromise(
        binding
          .respondToInteraction(
            ref,
            { interactionId: 'report-approval', decision },
            {
              actor: { kind: 'user', id },
            },
          )
          .pipe(
            Effect.match({
              onFailure: failure => ({ error: failure.reason }),
              onSuccess: snapshot => snapshot && { taskId: snapshot.taskId, runId: snapshot.runId },
            }),
          ),
      ),
    runNext: () => Effect.runPromise(binding.runNextCheckpoint()),
    snapshot: (ref: TaskRunIdentity) => Effect.runPromise(binding.taskStorage.getSnapshot(ref)),
    claim: (ref: TaskRunIdentity) => Effect.runPromise(binding.checkpointPersistence.claim(ref)),
    source: (ref: TaskRunIdentity) => Effect.runPromise(binding.taskStorage.loadSource(ref)),
    preparations: () => prepared,
  };
};
