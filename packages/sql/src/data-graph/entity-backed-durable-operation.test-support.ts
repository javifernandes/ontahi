import assert from 'node:assert/strict';

import {
  field,
  graphSchema,
  mutateEntity,
  query,
  selection,
  type DataGraphDefaultStorage,
  type DataGraphExecutionRuntime,
  type EntityMutationCommandExecutionRuntime,
} from '@ontahi/core';
import {
  createInProcessTaskRuntime,
  createSystemTaskTrigger,
  defineTaskExecution,
  defineTaskExecutionStep,
  entity,
  normalizeTaskTrigger,
  ontahi,
  type TaskRunIdentity,
  type TaskRunSource,
} from '@ontahi/core/runtime/server';
import { Deferred, Effect } from 'effect';

import {
  applyTaskRunSourcePatch,
  createTaskStorageAdapter,
} from '@ontahi/core/runtime/server/tasks';

const Run = entity({
  name: 'DurableOperationRun',
  fields: {
    id: field.id(),
    operationId: field.string(),
    status: field.enum(['queued', 'running', 'waiting', 'completed', 'failed', 'cancelled']),
    owner: field.nullable(field.string()),
    epoch: field.number(),
    leaseUntil: field.number(),
    source: field.json<TaskRunSource>(),
  },
});

export const createDurableOperationRunTable = (sourceColumn: 'TEXT' | 'JSONB') => `
  CREATE TABLE durable_operation_runs (
    id TEXT PRIMARY KEY, operation_id TEXT NOT NULL, status TEXT NOT NULL,
    owner TEXT, epoch INTEGER NOT NULL, lease_until INTEGER NOT NULL, source ${sourceColumn} NOT NULL
  );
`;

type GraphStorage = DataGraphDefaultStorage<
  DataGraphExecutionRuntime<unknown> & EntityMutationCommandExecutionRuntime<unknown>
>;

type ReportInput = { title: string };
type ReportState = { step: 'prepare' } | { step: 'finish'; draft: string };

const mutations = mutateEntity(Run);
const run = Effect.runPromise;
const unsupported = async (): Promise<never> => {
  throw new Error(
    'This test adapter only implements run creation, checkpoint writes and recovery.',
  );
};

export async function verifyEntityBackedDurableOperation(
  first: GraphStorage,
  second: GraphStorage,
) {
  const firstEntered = await run(Deferred.make<void>());
  const resumeFirst = await run(Deferred.make<void>());
  const recoveryEntered = await run(Deferred.make<void>());
  const resumeRecovery = await run(Deferred.make<void>());
  let now = 100;
  let prepares = 0;

  const mount = (graphStorage: GraphStorage, owner: string) => {
    let lease: { ref: TaskRunIdentity; epoch: number } | undefined;
    const byId = (ref: TaskRunIdentity) =>
      selection(Run, row => row.id.eq(ref.runId)).and(row => row.operationId.eq(ref.taskId));
    const read = async (ref: TaskRunIdentity) => {
      const record = await run(graph.get(query(Run).where(byId(ref)), undefined));
      assert.ok(record);
      return record;
    };

    const storage = createTaskStorageAdapter({
      async create(input) {
        const timestamp = new Date(now).toISOString();
        const source: TaskRunSource = {
          ...input,
          status: 'queued',
          input: input.input,
          trigger: normalizeTaskTrigger(input.trigger),
          updatedAt: timestamp,
          createdAt: timestamp,
        };
        await run(
          graph.runEntityMutationCommand(
            mutations.create({
              id: input.runId,
              operationId: input.taskId,
              status: 'queued',
              owner: null,
              epoch: 0,
              leaseUntil: 0,
              source,
            }),
          ),
        );
        return source;
      },
      load: async ref => (await read(ref)).source,
      async update(ref, patch) {
        if (!lease || lease.ref.runId !== ref.runId || lease.ref.taskId !== ref.taskId) {
          throw new Error('The test worker must acquire the run before updating it.');
        }
        const { epoch } = lease;
        const { source } = await read(ref);
        const next = applyTaskRunSourcePatch(source, patch, new Date(now).toISOString());
        const delta = await run(
          graph.runEntityMutationCommand(
            mutations.updateSelection(
              byId(ref)
                .and(row => row.epoch.eq(epoch))
                .and(row => row.owner.eq(owner))
                .and(row => row.leaseUntil.gt(now))
                .toAst(),
              { source: next, status: next.status },
            ),
          ),
        );
        if (!delta.updated.length) {
          throw {
            reason: 'task_worker_lease_lost',
            message: 'The worker no longer owns this run.',
          };
        }
        return next;
      },
      claim: unsupported,
      cancelEvent: unsupported,
      listRecent: unsupported,
      listRecentForActor: unsupported,
      listBySubject: unsupported,
    });

    const Job = entity({
      name: 'EntityBackedJob',
      fields: { id: field.id() },
      operations: ({ operation }) => ({
        prepareReport: operation({
          input: graphSchema.object({ title: graphSchema.string() }),
          output: graphSchema.string(),
          durable: {
            runtime: 'in-process',
            trigger: createSystemTaskTrigger({ actor: { kind: 'system' } }),
            execution: defineTaskExecution<ReportInput, ReportState, string>({
              initial: () => ({ step: 'prepare' }),
              steps: {
                prepare: defineTaskExecutionStep({
                  run: ({ input }) =>
                    Effect.sync(() => {
                      prepares += 1;
                      return {
                        kind: 'continue' as const,
                        state: { step: 'finish', draft: input.title.toUpperCase() },
                      };
                    }),
                }),
                finish: defineTaskExecutionStep({
                  run: ({ state }) =>
                    Effect.gen(function* () {
                      assert.equal(state.step, 'finish');
                      assert.equal(state.draft, 'REPORT');
                      if (owner === 'first') {
                        yield* Deferred.succeed(firstEntered, undefined);
                        yield* Deferred.await(resumeFirst);
                      } else {
                        yield* Deferred.succeed(recoveryEntered, undefined);
                        yield* Deferred.await(resumeRecovery);
                      }
                      return { kind: 'complete' as const, result: `${owner}: ${state.draft}` };
                    }),
                }),
              },
            }),
          },
          run: () => Effect.dieMessage('The runner must use the persisted steps.'),
        }),
      }),
    });

    const makeRunner = () => createInProcessTaskRuntime({ storage, deferExplicitExecution: true });
    let runner: ReturnType<typeof makeRunner> | undefined;
    const app = ontahi({
      storage: graphStorage,
      entities: [Run, Job],
      tasks: {
        storage,
        executor: {
          createRuntime: () => {
            runner = makeRunner();
            return runner;
          },
        },
      },
    });
    const graph = graphStorage.createRuntime();

    return {
      read,
      start: () =>
        app.invokeOperation(app.graph.entities.EntityBackedJob.domain.prepareReport, {
          title: 'Report',
        }),
      async claim(ref: TaskRunIdentity) {
        const { epoch } = await read(ref);
        const delta = await run(
          graph.runEntityMutationCommand(
            mutations.updateSelection(
              byId(ref)
                .and(row => row.status.in(['queued', 'running']))
                .and(row => row.epoch.eq(epoch))
                .and(row => row.leaseUntil.lte(now))
                .toAst(),
              { owner, epoch: epoch + 1, leaseUntil: now + 10 },
            ),
          ),
        );
        if (!delta.updated.length) return false;
        lease = { ref, epoch: epoch + 1 };
        return true;
      },
      drive(ref: TaskRunIdentity) {
        assert.ok(runner);
        return run(Effect.either(runner.runCheckpoint(ref)));
      },
    };
  };

  const a = mount(first, 'first');
  const b = mount(second, 'recovery');
  const started = await a.start();
  assert.ok(started.ok);
  const value = started.value;
  assert.ok(typeof value === 'object' && value !== null);
  assert.ok('taskId' in value && typeof value.taskId === 'string');
  assert.ok('runId' in value && typeof value.runId === 'string');
  const ref = { taskId: value.taskId, runId: value.runId };
  assert.equal(await a.claim(ref), true);

  const original = a.drive(ref);
  let recovered: typeof original | undefined;
  const entered = (gate: Deferred.Deferred<void>, drive: typeof original) =>
    Promise.race([
      run(Deferred.await(gate).pipe(Effect.timeout('5 seconds'))),
      drive.then(result =>
        assert.fail(`Runner exited before entering finish: ${JSON.stringify(result)}`),
      ),
    ]);
  try {
    await entered(firstEntered, original);
    const saved = await b.read(ref);
    assert.equal(saved.epoch, 1);
    assert.deepEqual(saved.source.checkpoint?.state, { step: 'finish', draft: 'REPORT' });
    now = 109;
    assert.equal(await b.claim(ref), false);
    now = 110;
    assert.equal(await b.claim(ref), true);
    recovered = b.drive(ref);
    await entered(recoveryEntered, recovered);
    assert.equal(prepares, 1);

    now = 111;
    await run(Deferred.succeed(resumeFirst, undefined));
    const stale = await original;
    assert.equal(stale._tag, 'Left');
    assert.equal(stale.left.reason, 'task_worker_lease_lost');
    const held = await b.read(ref);
    assert.equal(held.owner, 'recovery');
    assert.equal(held.epoch, 2);
    assert.equal(held.source.status, 'running');
    assert.equal(held.source.result, undefined);

    await run(Deferred.succeed(resumeRecovery, undefined));
    const completion = await recovered;
    assert.equal(completion._tag, 'Right');
    assert.equal(completion.right, true);
    const completed = await a.read(ref);
    assert.equal(completed.source.status, 'completed');
    assert.equal(completed.source.result, 'recovery: REPORT');
    assert.equal(completed.source.checkpoint, undefined);
  } finally {
    await run(Deferred.succeed(resumeFirst, undefined));
    await run(Deferred.succeed(resumeRecovery, undefined));
    await Promise.allSettled([original, recovered]);
  }
}
