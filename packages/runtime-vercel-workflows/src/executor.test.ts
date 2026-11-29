import { field, value } from '@ontahi/core';
import {
  defineEvent,
  getRequiredDataGraphRuntime,
  type OperationRuntimeContext,
} from '@ontahi/core/runtime/server';
import type {
  TaskDefinition,
  TaskExecutionState,
  TaskRunSource,
} from '@ontahi/core/runtime/server/tasks';
import { Effect } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createHook, hookResponses, workflowSleep } = vi.hoisted(() => ({
  createHook: vi.fn(),
  hookResponses: [] as unknown[],
  workflowSleep: vi.fn(() => Promise.resolve()),
}));

vi.mock('server-only', () => ({}));
vi.mock('workflow', () => ({ createHook, sleep: workflowSleep }));

const taskDefinitions = new Map<string, TaskDefinition<any, any>>();
const loadSource = vi.fn();
const update = vi.fn();
const claimEvent = vi.fn();
const cancelEvent = vi.fn();
const writeProgressEvent = vi.fn(() => Promise.resolve());
const writeResultEvent = vi.fn(() => Promise.resolve());

const ExportReady = defineEvent({
  id: 'FixtureExportReady',
  version: 1,
  description: 'A fixture export is ready.',
  payload: value('FixtureExportReadyPayload', {
    requestId: field.string(),
    url: field.string(),
  }),
});

const createExecutor = async (
  createExecutionContext?: (source: TaskRunSource) => OperationRuntimeContext | undefined,
  events?: Parameters<typeof import('./executor.js').createVercelWorkflowTaskExecutor>[0]['events'],
  updateIfStatus?: Parameters<
    typeof import('./executor.js').createVercelWorkflowTaskExecutor
  >[0]['taskRunStore']['updateIfStatus'],
  claimTimer?: Parameters<
    typeof import('./executor.js').createVercelWorkflowTaskExecutor
  >[0]['taskRunStore']['claimTimer'],
) => {
  const { createVercelWorkflowTaskExecutor } = await import('./executor.js');

  return createVercelWorkflowTaskExecutor({
    taskRunStore: {
      loadSource,
      update,
      ...(updateIfStatus ? { updateIfStatus } : {}),
      ...(claimTimer ? { claimTimer } : {}),
      claimEvent,
      cancelEvent,
    },
    getTaskDefinition: taskId => taskDefinitions.get(taskId),
    ...(createExecutionContext ? { createExecutionContext } : {}),
    ...(events ? { events } : {}),
    writeProgressEvent,
    writeResultEvent,
  });
};

describe('vercel workflow task executor', () => {
  beforeEach(() => {
    taskDefinitions.clear();
    loadSource.mockReset();
    update.mockReset();
    claimEvent.mockReset();
    cancelEvent.mockReset();
    writeProgressEvent.mockClear();
    writeResultEvent.mockClear();
    workflowSleep.mockClear();
    createHook.mockReset();
    hookResponses.length = 0;
    createHook.mockImplementation(({ token }: { token: string }) =>
      Object.assign(Promise.resolve(hookResponses.shift()), {
        token,
        getConflict: () => Promise.resolve(null),
        dispose: vi.fn(),
      }),
    );
    update.mockImplementation(ref =>
      Effect.succeed({
        ...ref,
        status: 'running',
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
  });

  it('rehydrates workflow context from the task run before calling generated steps', async () => {
    const trigger = {
      cause: 'user_request',
      actor: {
        kind: 'user',
        id: 'user-1',
      },
      ingress: {
        kind: 'server_action',
      },
    } as const;
    const subject = {
      type: 'book',
      id: 'book-1',
    };
    loadSource.mockReturnValue(
      Effect.succeed({
        taskId: 'fixture.say-hello',
        runId: 'bookops-run-1',
        status: 'queued',
        input: {},
        trigger,
        subject,
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
    const runStep = vi.fn(async input => ({ stepInput: input.input }));
    taskDefinitions.set('fixture.say-hello', {
      id: 'fixture.say-hello',
      run: (_input: unknown, context) =>
        Effect.gen(function* () {
          const stepResult = yield* context.step('prepare-hello', { greeting: 'Hi' });

          return {
            actorId: context.trigger.actor?.id,
            subjectId: context.subject?.id,
            stepResult,
          };
        }),
    });
    const executor = await createExecutor();

    const result = await executor.runTask(
      {
        taskId: 'fixture.say-hello',
        runId: 'bookops-run-1',
      },
      runStep,
    );

    expect(result).toEqual({
      actorId: 'user-1',
      subjectId: 'book-1',
      stepResult: {
        stepInput: {
          greeting: 'Hi',
        },
      },
    });
    expect(runStep).toHaveBeenCalledWith({
      taskId: 'fixture.say-hello',
      runId: 'bookops-run-1',
      stepName: 'prepare-hello',
      input: {
        greeting: 'Hi',
      },
    });
    expect(loadSource).toHaveBeenCalledWith({
      taskId: 'fixture.say-hello',
      runId: 'bookops-run-1',
    });
    expect(update).toHaveBeenCalledWith(
      {
        taskId: 'fixture.say-hello',
        runId: 'bookops-run-1',
      },
      expect.objectContaining({
        status: 'completed',
        result,
      }),
    );
    expect(writeResultEvent).toHaveBeenCalledWith('bookops-run-1', result);
  });

  it('uses the durable Workflow sleep primitive from task context', async () => {
    loadSource.mockReturnValue(
      Effect.succeed({
        taskId: 'fixture.wait',
        runId: 'bookops-run-1',
        status: 'queued',
        input: {},
        trigger: { cause: 'user_request' },
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
    taskDefinitions.set('fixture.wait', {
      id: 'fixture.wait',
      run: (_input: unknown, context) =>
        Effect.gen(function* () {
          yield* context.sleep(20_000);
          return { waited: true };
        }),
    });
    const executor = await createExecutor();

    await expect(
      executor.runTask(
        {
          taskId: 'fixture.wait',
          runId: 'bookops-run-1',
        },
        vi.fn(),
      ),
    ).resolves.toEqual({ waited: true });

    expect(workflowSleep).toHaveBeenCalledWith(20_000);
  });

  it('rehydrates the host execution context for graph-backed explicit steps', async () => {
    const dataGraphRuntime = { name: 'todo-runtime' };
    const source = {
      taskId: 'fixture.context',
      runId: 'bookops-run-1',
      status: 'queued' as const,
      input: {},
      trigger: { cause: 'user_request' },
      updatedAt: '2026-06-03T00:00:00.000Z',
    };
    loadSource.mockReturnValue(Effect.succeed(source));
    taskDefinitions.set('fixture.context', {
      id: 'fixture.context',
      execution: {
        initial: () => ({ step: 'complete' }),
        steps: {
          complete: {
            run: () =>
              Effect.succeed({
                kind: 'complete',
                result: { runtime: getRequiredDataGraphRuntime<typeof dataGraphRuntime>().name },
              } as const),
          },
        },
      },
      run: () => Effect.die('unused'),
    });
    const executor = await createExecutor(() => ({
      scope: 'fixture.context',
      telemetrySpanName: 'fixture.context',
      resources: new Map([['dataGraph.runtime', dataGraphRuntime]]),
    }));

    await expect(
      executor.runTask({ taskId: source.taskId, runId: source.runId }, vi.fn()),
    ).resolves.toEqual({ runtime: 'todo-runtime' });
  });

  it.each(['live', 'recreated', 'invalid', 'unsupported'] as const)(
    'handles a %s timer',
    async mode => {
      const ref = { taskId: 'fixture.timer', runId: 'timer-run' };
      const dueAt = '2026-12-03T00:00:00.000Z';
      let source: TaskRunSource = {
        ...ref,
        status: 'queued',
        input: undefined,
        trigger: { cause: 'system' },
        updatedAt: '2026-06-03T00:00:00.000Z',
      };
      loadSource.mockImplementation(() => Effect.succeed(source));
      update.mockImplementation((_identity, patch) => {
        source = { ...source, ...patch };
        return Effect.succeed(source);
      });
      let wakeClaims = 0;
      let allowWakeClaims!: () => void;
      const bothTryingToClaim = new Promise<void>(resolve => {
        allowWakeClaims = resolve;
      });
      const makeExecutor = () =>
        createExecutor(
          undefined,
          undefined,
          (_identity, status, patch) =>
            Effect.sync(() => {
              if (source.status !== status) return undefined;
              source = { ...source, ...patch };
              return source;
            }),
          mode === 'unsupported'
            ? undefined
            : (_identity, timerId, checkpoint) => {
                const compareAndSet = Effect.sync(() => {
                  if (source.status !== 'waiting' || source.checkpoint?.timer?.id !== timerId)
                    return undefined;
                  source = { ...source, status: 'running', checkpoint };
                  return source;
                });
                if (mode !== 'recreated') return compareAndSet;
                return Effect.promise(() => {
                  wakeClaims++;
                  if (wakeClaims === 2) allowWakeClaims();
                  return bothTryingToClaim;
                }).pipe(Effect.zipRight(compareAndSet));
              },
        );
      const prepare = vi.fn(() =>
        Effect.succeed({
          kind: 'timer' as const,
          dueAt: mode === 'invalid' ? 'tomorrow' : dueAt,
          state: { step: 'resume', marker: 'saved' },
        }),
      );
      const resume = vi.fn(({ state }: { state: TaskExecutionState }) =>
        Effect.succeed({ kind: 'complete' as const, result: Reflect.get(state, 'marker') }),
      );
      taskDefinitions.set(ref.taskId, {
        id: ref.taskId,
        execution: {
          initial: () => ({ step: 'prepare' }),
          steps: { prepare: { run: prepare }, resume: { run: resume } },
        },
        run: () => Effect.dieMessage('Explicit execution required'),
      });
      if (mode === 'invalid' || mode === 'unsupported') {
        const executor = await makeExecutor();
        await expect(executor.runTask(ref, vi.fn())).rejects.toMatchObject({
          reason: mode === 'invalid' ? 'task_definition_invalid' : 'task_timer_unavailable',
        });
        expect(workflowSleep).not.toHaveBeenCalled();
        expect(resume).not.toHaveBeenCalled();
        return;
      }
      let releaseFirst!: () => void;
      let releaseSecond!: () => void;
      workflowSleep.mockImplementationOnce(
        () =>
          new Promise<void>(resolve => {
            releaseFirst = resolve;
          }),
      );
      if (mode === 'recreated')
        workflowSleep.mockImplementationOnce(
          () =>
            new Promise<void>(resolve => {
              releaseSecond = resolve;
            }),
        );
      const first = (await makeExecutor()).runTask(ref, vi.fn());
      await vi.waitFor(() => expect(workflowSleep).toHaveBeenCalledTimes(1));
      expect(source).toMatchObject({
        ...ref,
        status: 'waiting',
        checkpoint: {
          state: { step: 'resume', marker: 'saved' },
          timer: { dueAtMs: Date.parse(dueAt) },
        },
      });

      if (mode === 'recreated') {
        const recovered = (await makeExecutor()).runTask(ref, vi.fn());
        await vi.waitFor(() => expect(workflowSleep).toHaveBeenCalledTimes(2));
        expect(workflowSleep.mock.calls).toEqual([[new Date(dueAt)], [new Date(dueAt)]]);
        expect(resume).not.toHaveBeenCalled();
        releaseFirst();
        releaseSecond();
        const outcomes = await Promise.all([first, recovered]);
        expect(wakeClaims).toBe(2);
        expect(outcomes.filter(value => value !== undefined)).toEqual(['saved']);
      } else {
        expect(workflowSleep).toHaveBeenCalledExactlyOnceWith(new Date(dueAt));
        expect(resume).not.toHaveBeenCalled();
        releaseFirst();
        await expect(first).resolves.toBe('saved');
      }
      expect(source).toMatchObject({ ...ref, status: 'completed', result: 'saved' });
      expect(prepare).toHaveBeenCalledOnce();
      expect(resume).toHaveBeenCalledOnce();
    },
  );

  it('fails explicitly when a workflow task requests an unsupported interaction', async () => {
    loadSource.mockReturnValue(
      Effect.succeed({
        taskId: 'fixture.choose',
        runId: 'bookops-run-1',
        status: 'queued',
        input: {},
        trigger: { cause: 'user_request' },
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
    taskDefinitions.set('fixture.choose', {
      id: 'fixture.choose',
      run: (_input: unknown, context) =>
        context.interact.choice({
          prompt: 'Continue?',
          options: [{ id: 'yes', label: 'Yes', value: true }],
        }),
    });
    const executor = await createExecutor();

    await expect(
      executor.runTask(
        {
          taskId: 'fixture.choose',
          runId: 'bookops-run-1',
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      reason: 'task_interaction_unavailable',
      taskId: 'fixture.choose',
      runId: 'bookops-run-1',
    });
    expect(update).toHaveBeenCalledWith(
      {
        taskId: 'fixture.choose',
        runId: 'bookops-run-1',
      },
      expect.objectContaining({
        status: 'failed',
        error: {
          code: 'task_interaction_unavailable',
          message: 'Task interaction is unavailable for this runtime.',
        },
      }),
    );
  });

  it('fails explicitly when a workflow task requests an unsupported approval', async () => {
    loadSource.mockReturnValue(
      Effect.succeed({
        taskId: 'fixture.approve',
        runId: 'bookops-run-1',
        status: 'queued',
        input: {},
        trigger: { cause: 'user_request' },
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
    taskDefinitions.set('fixture.approve', {
      id: 'fixture.approve',
      run: (_input: unknown, context) =>
        context.interact.approval({
          prompt: 'Apply this change?',
          proposal: {
            id: 'change-1',
            summary: 'Apply one exact change.',
            requests: [{ version: 1, kind: 'graph-command' }],
          },
        }),
    });
    const executor = await createExecutor();

    await expect(
      executor.runTask(
        {
          taskId: 'fixture.approve',
          runId: 'bookops-run-1',
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      reason: 'task_interaction_unavailable',
      taskId: 'fixture.approve',
      runId: 'bookops-run-1',
    });
  });

  it('fails explicitly when a workflow task requests unsupported input', async () => {
    loadSource.mockReturnValue(
      Effect.succeed({
        taskId: 'fixture.input',
        runId: 'bookops-run-1',
        status: 'queued',
        input: {},
        trigger: { cause: 'user_request' },
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
    taskDefinitions.set('fixture.input', {
      id: 'fixture.input',
      run: (_input: unknown, context) =>
        context.interact.input({
          prompt: 'What title?',
          input: { type: 'string' },
        }),
    });
    const executor = await createExecutor();

    await expect(
      executor.runTask(
        {
          taskId: 'fixture.input',
          runId: 'bookops-run-1',
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      reason: 'task_interaction_unavailable',
      taskId: 'fixture.input',
      runId: 'bookops-run-1',
    });
  });

  it('runs one explicit execution unchanged across choice and approval hooks', async () => {
    const run = vi.fn(() => Effect.succeed({ completed: true }));
    const proposal = {
      id: 'proposal-1',
      summary: 'Delete the selected items.',
      requests: [{ version: 1, kind: 'graph-command' }],
    };
    let source = {
      taskId: 'fixture.explicit-execution',
      runId: 'bookops-run-1',
      status: 'queued' as const,
      input: { candidates: ['one', 'two'] },
      trigger: { cause: 'user_request' },
      updatedAt: '2026-06-03T00:00:00.000Z',
    };
    loadSource.mockImplementation(() => Effect.succeed(source));
    update.mockImplementation((_ref, patch) => {
      source = { ...source, ...patch } as typeof source;
      return Effect.succeed(source);
    });
    hookResponses.push(
      { interactionId: 'choose-item', optionId: 'two' },
      { interactionId: 'approve-item', decision: 'approve' },
    );
    taskDefinitions.set('fixture.explicit-execution', {
      id: 'fixture.explicit-execution',
      execution: {
        initial: () => ({ step: 'choose' }),
        steps: {
          choose: {
            run: ({ state, response }) =>
              response
                ? Effect.succeed({ kind: 'continue', state: { step: 'approve' } } as const)
                : Effect.succeed({
                    kind: 'interaction',
                    state,
                    interaction: {
                      id: 'choose-item',
                      prompt: 'Which item?',
                      options: [
                        { id: 'one', label: 'One', value: 'one' },
                        { id: 'two', label: 'Two', value: 'two' },
                      ],
                    },
                  } as const),
          },
          approve: {
            run: ({ state, response }) =>
              response
                ? Effect.succeed({
                    kind: 'complete',
                    result: { completed: true },
                  } as const)
                : Effect.succeed({
                    kind: 'interaction',
                    state,
                    interaction: {
                      id: 'approve-item',
                      prompt: 'Apply?',
                      proposal,
                    },
                  } as const),
          },
        },
      },
      run,
    });
    const executor = await createExecutor();

    await expect(
      executor.runTask(
        {
          taskId: 'fixture.explicit-execution',
          runId: 'bookops-run-1',
        },
        vi.fn(),
      ),
    ).resolves.toEqual({ completed: true });
    expect(run).not.toHaveBeenCalled();
    expect(createHook).toHaveBeenCalledTimes(2);
    expect(createHook.mock.calls.map(([options]) => options.token)).toEqual([
      expect.stringMatching(/^ontahi-task-interaction:/),
      expect.stringMatching(/^ontahi-task-interaction:/),
    ]);
    expect(createHook.mock.calls[0]![0].token).not.toBe(createHook.mock.calls[1]![0].token);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'fixture.explicit-execution' }),
      expect.objectContaining({
        status: 'waiting',
        checkpoint: expect.objectContaining({
          interaction: expect.objectContaining({ id: 'approve-item', proposal }),
        }),
      }),
    );
    expect(update).toHaveBeenLastCalledWith(
      {
        taskId: 'fixture.explicit-execution',
        runId: 'bookops-run-1',
      },
      expect.objectContaining({
        status: 'completed',
        result: { completed: true },
      }),
    );
  });

  it('publishes a new wait after consuming a response when consecutive interactions reuse an id', async () => {
    let source = {
      taskId: 'fixture.repeated-interaction',
      runId: 'bookops-run-1',
      status: 'queued' as const,
      input: {},
      trigger: { cause: 'user_request' },
      updatedAt: '2026-06-03T00:00:00.000Z',
    };
    loadSource.mockImplementation(() => Effect.succeed(source));
    update.mockImplementation((_ref, patch) => {
      source = { ...source, ...patch } as typeof source;
      return Effect.succeed(source);
    });
    hookResponses.push(
      { interactionId: 'approve', decision: 'approve' },
      { interactionId: 'approve', decision: 'approve' },
    );
    taskDefinitions.set('fixture.repeated-interaction', {
      id: 'fixture.repeated-interaction',
      execution: {
        initial: () => ({ step: 'approve', phase: 1 }),
        steps: {
          approve: {
            run: ({ state, response }) => {
              const phase = (state as { phase?: number }).phase;
              if (!response) {
                return Effect.succeed({
                  kind: 'interaction',
                  state,
                  interaction: {
                    id: 'approve',
                    prompt: `Approve phase ${String(phase)}?`,
                    proposal: {
                      id: `proposal-${String(phase)}`,
                      summary: `Apply phase ${String(phase)}.`,
                      requests: [{ version: 1, kind: 'graph-command' }],
                    },
                  },
                } as const);
              }
              if (phase === 1) {
                return Effect.succeed({
                  kind: 'interaction',
                  state: { step: 'approve', phase: 2 },
                  interaction: {
                    id: 'approve',
                    prompt: 'Approve phase 2?',
                    proposal: {
                      id: 'proposal-2',
                      summary: 'Apply phase 2.',
                      requests: [{ version: 1, kind: 'graph-command' }],
                    },
                  },
                } as const);
              }
              return Effect.succeed({ kind: 'complete', result: { completed: true } } as const);
            },
          },
        },
      },
      run: () => Effect.die('unused'),
    });
    const executor = await createExecutor();

    await expect(
      executor.runTask({ taskId: 'fixture.repeated-interaction', runId: 'bookops-run-1' }, vi.fn()),
    ).resolves.toEqual({ completed: true });

    const checkpoints = update.mock.calls
      .map(([, patch]) => patch)
      .filter(patch => patch.checkpoint);
    expect(checkpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: 'running',
          checkpoint: { version: 1, state: { step: 'approve', phase: 2 } },
        }),
      ]),
    );
    expect(checkpoints.filter(patch => patch.status === 'waiting')).toHaveLength(2);
    expect(createHook).toHaveBeenCalledTimes(2);
  });

  it.each(['new', 'persisted'] as const)('resumes a %s Event wait', async mode => {
    const ref = { taskId: 'fixture.event-wait', runId: 'bookops-run-1' };
    let source: TaskRunSource = {
      ...ref,
      status: 'queued',
      input: { requestId: 'request-1' },
      trigger: { cause: 'user_request' },
      updatedAt: '2026-06-03T00:00:00.000Z',
    };
    if (mode === 'persisted') {
      source = {
        ...source,
        status: 'waiting',
        checkpoint: {
          version: 1,
          state: { step: 'resume' },
          eventWait: {
            id: 'export-request-1',
            kind: 'event',
            eventId: ExportReady.id,
            eventVersion: ExportReady.version,
            correlation: { requestId: 'request-1' },
            createdAt: '2026-06-03T00:00:00.000Z',
            timeoutAt: '2026-06-03T00:02:00.000Z',
            onTimeout: 'continue',
          },
        },
      };
    }
    loadSource.mockImplementation(() => Effect.succeed(source));
    update.mockImplementation((_identity, patch) => {
      source = { ...source, ...patch };
      return Effect.succeed(source);
    });
    const occurrence = {
      kind: 'event-occurrence' as const,
      occurrenceId: 'occurrence-1',
      eventId: ExportReady.id,
      eventVersion: ExportReady.version,
      occurredAt: '2026-06-03T00:01:00.000Z',
      payload: { requestId: 'request-1', url: 'https://example.test/export' },
      correlation: { requestId: 'request-1' },
    };
    const claim = {
      claimId: 'claim-1',
      consumerId: `task-runtime:${ref.taskId}:${ref.runId}`,
      leaseExpiresAt: '2026-06-03T00:02:00.000Z',
      delivery: {
        kind: 'event-delivery' as const,
        deliveryId: 'delivery-1',
        subscriptionId: `task:${ref.taskId}:${ref.runId}:event-wait:export-request-1`,
        attempt: 1,
        occurrence,
      },
    };
    const register = vi.fn(() => Promise.resolve());
    const claimDelivery = vi.fn(() => Promise.resolve(claim));
    const acknowledge = vi.fn(() => Promise.resolve());
    const cancel = vi.fn(() => Promise.resolve());
    claimEvent.mockImplementation((_identity, _waitId, checkpoint) => {
      source = { ...source, status: 'running', checkpoint };
      return Effect.succeed(source);
    });
    taskDefinitions.set('fixture.event-wait', {
      id: 'fixture.event-wait',
      execution: {
        initial: () => ({ step: 'wait', requestId: 'request-1' }),
        steps: {
          resume: {
            run: ({ event }) =>
              Effect.succeed({
                kind: 'complete',
                result: { url: (event?.payload as { url: string } | undefined)?.url },
              } as const),
          },
          wait: {
            run: ({ state, event }) =>
              event
                ? Effect.succeed({
                    kind: 'complete',
                    result: { url: (event.payload as { url: string }).url },
                  } as const)
                : Effect.succeed({
                    kind: 'event',
                    state,
                    event: {
                      id: 'export-request-1',
                      declaration: ExportReady,
                      correlation: { requestId: 'request-1' },
                    },
                  } as const),
          },
        },
      },
      run: () => Effect.die('unused'),
    });
    const executor = await createExecutor(undefined, {
      declarations: [ExportReady],
      runtime: {
        capabilities: {
          liveSubscription: false,
          retention: true,
          replay: false,
          durableAcceptance: true,
          durableDelivery: true,
          deliveryInspection: false,
          acknowledgement: true,
          ordering: 'subscription',
          deduplication: false,
          atomicPublication: false,
          overflowBehavior: 'spill',
        },
        accept: vi.fn(),
        subscribe: vi.fn(),
        durableDelivery: {
          register,
          claim: claimDelivery,
          acknowledge,
          release: vi.fn(() => Promise.resolve()),
          retryAfter: vi.fn(() => Promise.resolve()),
          fail: vi.fn(() => Promise.resolve()),
          cancel,
        },
      },
    });

    await expect(executor.runTask(ref, vi.fn())).resolves.toEqual({
      url: 'https://example.test/export',
    });
    expect(register).toHaveBeenCalledWith({
      id: claim.delivery.subscriptionId,
      eventId: ExportReady.id,
      eventVersion: ExportReady.version,
      correlation: { requestId: 'request-1' },
    });
    expect(claimEvent).toHaveBeenCalledWith(
      ref,
      'export-request-1',
      expect.objectContaining({
        eventOccurrence: occurrence,
        eventResume: expect.objectContaining({
          occurrenceId: occurrence.occurrenceId,
          deliveryId: claim.delivery.deliveryId,
          claimId: claim.claimId,
        }),
      }),
    );
    expect(acknowledge).toHaveBeenCalledWith(claim);
    expect(cancel).toHaveBeenCalledWith(claim.delivery.subscriptionId);
  });

  it('rejects Event waits before publishing when durable Event capabilities are unavailable', async () => {
    loadSource.mockReturnValue(
      Effect.succeed({
        taskId: 'fixture.event-wait-unavailable',
        runId: 'bookops-run-1',
        status: 'queued',
        input: {},
        trigger: { cause: 'user_request' },
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
    taskDefinitions.set('fixture.event-wait-unavailable', {
      id: 'fixture.event-wait-unavailable',
      execution: {
        initial: () => ({ step: 'wait' }),
        steps: {
          wait: {
            run: ({ state }) =>
              Effect.succeed({
                kind: 'event',
                state,
                event: { declaration: ExportReady },
              } as const),
          },
        },
      },
      run: () => Effect.die('unused'),
    });
    const executor = await createExecutor();

    await expect(
      executor.runTask(
        { taskId: 'fixture.event-wait-unavailable', runId: 'bookops-run-1' },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ reason: 'task_event_runtime_unavailable' });
    expect(update).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: 'waiting' }),
    );
  });

  it('replays a claimed Event occurrence from the persisted checkpoint without claiming again', async () => {
    const ref = { taskId: 'fixture.event-replay', runId: 'bookops-run-1' };
    const occurrence = {
      kind: 'event-occurrence' as const,
      occurrenceId: 'occurrence-1',
      eventId: ExportReady.id,
      eventVersion: ExportReady.version,
      occurredAt: '2026-06-03T00:01:00.000Z',
      payload: { requestId: 'request-1', url: 'https://example.test/replayed' },
    };
    loadSource.mockReturnValue(
      Effect.succeed({
        ...ref,
        status: 'running',
        input: {},
        trigger: { cause: 'user_request' },
        checkpoint: {
          version: 1,
          state: { step: 'wait' },
          eventOccurrence: occurrence,
        },
        updatedAt: '2026-06-03T00:01:00.000Z',
      }),
    );
    taskDefinitions.set(ref.taskId, {
      id: ref.taskId,
      execution: {
        initial: () => ({ step: 'wait' }),
        steps: {
          wait: {
            run: ({ event }) =>
              event
                ? Effect.succeed({
                    kind: 'complete',
                    result: { url: (event.payload as { url: string }).url },
                  } as const)
                : Effect.die('persisted occurrence missing'),
          },
        },
      },
      run: () => Effect.die('unused'),
    });
    const executor = await createExecutor();

    await expect(executor.runTask(ref, vi.fn())).resolves.toEqual({
      url: 'https://example.test/replayed',
    });
    expect(claimEvent).not.toHaveBeenCalled();
  });

  it('fails rather than publishing a wait when another workflow owns the native hook', async () => {
    loadSource.mockReturnValue(
      Effect.succeed({
        taskId: 'fixture.conflict',
        runId: 'bookops-run-1',
        status: 'queued',
        input: {},
        trigger: { cause: 'user_request' },
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
    createHook.mockImplementation(() => ({
      getConflict: () => Promise.resolve({ runId: 'other-workflow-run' }),
      then: vi.fn(),
      dispose: vi.fn(),
    }));
    taskDefinitions.set('fixture.conflict', {
      id: 'fixture.conflict',
      execution: {
        initial: () => ({ step: 'approve' }),
        steps: {
          approve: {
            run: ({ state }) =>
              Effect.succeed({
                kind: 'interaction',
                state,
                interaction: {
                  id: 'approve',
                  prompt: 'Approve?',
                  proposal: {
                    id: 'proposal',
                    summary: 'Exact proposal',
                    requests: [{ version: 1, kind: 'graph-command' }],
                  },
                },
              } as const),
          },
        },
      },
      run: () => Effect.die('unused'),
    });
    const executor = await createExecutor();

    await expect(
      executor.runTask({ taskId: 'fixture.conflict', runId: 'bookops-run-1' }, vi.fn()),
    ).rejects.toMatchObject({
      reason: 'task_definition_invalid',
      interactionId: 'approve',
      workflowRunId: 'other-workflow-run',
    });
    expect(update).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: 'waiting' }),
    );
  });

  it('validates persisted task input before running a workflow task', async () => {
    loadSource.mockReturnValue(
      Effect.succeed({
        taskId: 'fixture.say-hello',
        runId: 'bookops-run-1',
        status: 'queued',
        input: {
          name: '',
        },
        trigger: {
          cause: 'user_request',
        },
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
    const run = vi.fn(() => Effect.succeed({ message: 'Hi there' }));
    taskDefinitions.set('fixture.say-hello', {
      id: 'fixture.say-hello',
      input: value('SayHelloTaskInput', {
        name: field.nonEmptyString(),
      }),
      run,
    });
    const executor = await createExecutor();

    await expect(
      executor.runTask(
        {
          taskId: 'fixture.say-hello',
          runId: 'bookops-run-1',
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      reason: 'invalid_task_input',
    });
    expect(run).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith(
      {
        taskId: 'fixture.say-hello',
        runId: 'bookops-run-1',
      },
      expect.objectContaining({
        status: 'failed',
        error: {
          code: 'invalid_task_input',
          message: expect.any(String),
        },
      }),
    );
  });

  it('validates progress before persisting workflow task snapshots', async () => {
    loadSource.mockReturnValue(
      Effect.succeed({
        taskId: 'fixture.progress',
        runId: 'bookops-run-1',
        status: 'queued',
        input: {},
        trigger: { cause: 'user_request' },
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
    taskDefinitions.set('fixture.progress', {
      id: 'fixture.progress',
      progress: value('FixtureProgress', {
        percent: field.number({ min: 0, max: 100 }),
      }),
      run: (_input: unknown, context) =>
        Effect.gen(function* () {
          yield* context.progress({ percent: 101 });
          return { completed: true };
        }),
    });
    const executor = await createExecutor();

    await expect(
      executor.runTask(
        {
          taskId: 'fixture.progress',
          runId: 'bookops-run-1',
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      reason: 'invalid_task_progress',
    });
    expect(writeProgressEvent).not.toHaveBeenCalled();
  });

  it('validates final output before completing a workflow task', async () => {
    loadSource.mockReturnValue(
      Effect.succeed({
        taskId: 'fixture.output',
        runId: 'bookops-run-1',
        status: 'queued',
        input: {},
        trigger: { cause: 'user_request' },
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
    taskDefinitions.set('fixture.output', {
      id: 'fixture.output',
      output: value('FixtureOutput', {
        count: field.positiveInteger(),
      }),
      run: () => Effect.succeed({ count: 0 }),
    });
    const executor = await createExecutor();

    await expect(
      executor.runTask(
        {
          taskId: 'fixture.output',
          runId: 'bookops-run-1',
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      reason: 'invalid_task_output',
    });
    expect(writeResultEvent).not.toHaveBeenCalled();
  });

  it('validates step output before returning it to a workflow task', async () => {
    loadSource.mockReturnValue(
      Effect.succeed({
        taskId: 'fixture.step-output',
        runId: 'bookops-run-1',
        status: 'running',
        input: {},
        trigger: { cause: 'user_request' },
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
    taskDefinitions.set('fixture.step-output', {
      id: 'fixture.step-output',
      steps: {
        count: {
          id: 'count',
          output: value('CountStepOutput', {
            count: field.positiveInteger(),
          }),
          run: () => Effect.succeed({ count: 0 }),
        },
      },
      run: () => Effect.succeed({}),
    });
    const executor = await createExecutor();

    await expect(
      executor.runTaskStep(
        {
          taskId: 'fixture.step-output',
          runId: 'bookops-run-1',
          stepName: 'count',
          input: {},
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      reason: 'invalid_task_step_output',
    });
  });

  it('persists structured task failures embedded in Vercel Workflow step errors', async () => {
    loadSource.mockReturnValue(
      Effect.succeed({
        taskId: 'book.import-github-markdown',
        runId: 'bookops-run-1',
        status: 'queued',
        input: {},
        trigger: {
          cause: 'user_request',
        },
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
    taskDefinitions.set('book.import-github-markdown', {
      id: 'book.import-github-markdown',
      run: () =>
        Effect.fail(
          new Error(
            'Step "bookImportGithubMarkdownSourceStep" failed after 3 retries: {"reason":"github_markdown_import_failed","message":"Could not extract or sync the Markdown book. No chapter markdown files found under numbered part folders in /tmp/source","status":500}',
          ) as never,
        ),
    });
    const executor = await createExecutor();

    await expect(
      executor.runTask(
        {
          taskId: 'book.import-github-markdown',
          runId: 'bookops-run-1',
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      reason: 'github_markdown_import_failed',
      message:
        'Could not extract or sync the Markdown book. No chapter markdown files found under numbered part folders in /tmp/source',
    });
    expect(update).toHaveBeenCalledWith(
      {
        taskId: 'book.import-github-markdown',
        runId: 'bookops-run-1',
      },
      expect.objectContaining({
        status: 'failed',
        error: {
          code: 'github_markdown_import_failed',
          message:
            'Could not extract or sync the Markdown book. No chapter markdown files found under numbered part folders in /tmp/source',
        },
      }),
    );
  });

  it('rehydrates step context from the task run before calling nested generated steps', async () => {
    const trigger = {
      cause: 'external_event',
      ingress: {
        kind: 'http',
        deliveryId: 'delivery-1',
      },
      source: {
        provider: 'github',
        event: 'push',
      },
    } as const;
    const subject = {
      type: 'book',
      id: 'book-1',
    };
    loadSource.mockReturnValue(
      Effect.succeed({
        taskId: 'fixture.say-hello',
        runId: 'bookops-run-1',
        status: 'running',
        input: {},
        trigger,
        subject,
        updatedAt: '2026-06-03T00:00:00.000Z',
      }),
    );
    const runStep = vi.fn(async input => ({ nestedInput: input.input }));
    taskDefinitions.set('fixture.say-hello', {
      id: 'fixture.say-hello',
      steps: {
        'prepare-hello': {
          id: 'prepare-hello',
          run: (_input: unknown, context) =>
            Effect.gen(function* () {
              const nested = yield* context.step('finish-hello', { message: 'Hi there' });

              return {
                deliveryId: context.trigger.ingress?.deliveryId,
                subjectId: context.subject?.id,
                nested,
              };
            }),
        },
      },
      run: () => Effect.succeed({}),
    });
    const executor = await createExecutor();

    const result = await executor.runTaskStep(
      {
        taskId: 'fixture.say-hello',
        runId: 'bookops-run-1',
        stepName: 'prepare-hello',
        input: {},
      },
      runStep,
    );

    expect(result).toEqual({
      deliveryId: 'delivery-1',
      subjectId: 'book-1',
      nested: {
        nestedInput: {
          message: 'Hi there',
        },
      },
    });
    expect(runStep).toHaveBeenCalledWith({
      taskId: 'fixture.say-hello',
      runId: 'bookops-run-1',
      stepName: 'finish-hello',
      input: {
        message: 'Hi there',
      },
    });
  });
});
