import 'server-only';

import { serverContext, type EventOccurrence } from '@ontahi/core/runtime/server';
import {
  invalidTaskDefinitionFailure,
  isTaskExecutionState,
  materializeTaskExecutionInteraction,
  missingTaskStepFailure,
  validateTaskInput,
  validateTaskInteractionResponse,
  validateTaskOutput,
  validateTaskProgress,
  validateTaskStepInput,
  validateTaskStepOutput,
  taskInteractionUnavailableFailure,
  type TaskContext,
  type TaskDefinition,
  type TaskFailure,
  type TaskExecutionInteractionRequest,
  type TaskExecutionState,
  type TaskEventWaitRequest,
  type TaskInteractionResponse,
  type TaskRunIdentity,
  type TaskRunSource,
  type TaskSnapshot,
} from '@ontahi/core/runtime/server/tasks';
import { cloneJson } from '@ontahi/core/value/json';
import { Effect } from 'effect';
import { createHook, sleep as workflowSleep } from 'workflow';

import type {
  VercelTaskStepRunner,
  VercelTaskStepWorkflowInput,
  VercelTaskWorkflowInput,
  VercelWorkflowTaskExecutorOptions,
} from './contracts.js';
import { waitForVercelWorkflowEvent } from './event-waits.js';
import { vercelInteractionHookToken, vercelInteractionId } from './interactions.js';
import {
  claimVercelTaskTimer,
  createVercelTaskTimer,
  isActiveVercelTask,
  parkVercelTaskTimer,
  updateVercelTask,
  type VercelTaskTimer,
} from './lifecycle.js';

export type {
  VercelTaskStepRunner,
  VercelTaskStepWorkflow,
  VercelTaskStepWorkflowInput,
  VercelTaskWorkflow,
  VercelTaskWorkflowInput,
  VercelWorkflowTaskExecutorOptions,
  VercelWorkflowTaskExecutorStore,
} from './contracts.js';

const now = () => new Date().toISOString();

const createTaskWorkflowFailure = (
  reason: string,
  message: string,
  extra?: Record<string, unknown>,
): TaskFailure => ({
  reason,
  message,
  ...(extra ?? {}),
});

const isTaskFailure = (value: unknown): value is TaskFailure =>
  typeof value === 'object' &&
  value !== null &&
  'reason' in value &&
  'message' in value &&
  typeof (value as { reason: unknown }).reason === 'string' &&
  typeof (value as { message: unknown }).message === 'string';

const tryParseJsonObject = (value: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(value) as unknown;
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const extractStructuredTaskFailure = (message: string): TaskFailure | null => {
  const direct = tryParseJsonObject(message);
  const firstJsonBrace = message.indexOf('{');
  const lastJsonBrace = message.lastIndexOf('}');
  const embedded =
    direct ??
    (firstJsonBrace >= 0 && lastJsonBrace > firstJsonBrace
      ? tryParseJsonObject(message.slice(firstJsonBrace, lastJsonBrace + 1))
      : null);
  const reason = embedded?.reason;
  const failureMessage = embedded?.message;

  if (embedded && typeof reason === 'string' && typeof failureMessage === 'string') {
    return createTaskWorkflowFailure(reason, failureMessage, {
      ...(typeof embedded.status === 'number' ? { status: embedded.status } : {}),
    });
  }

  return null;
};

const getErrorMessage = (error: unknown): string | undefined => {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof (error as { message: unknown }).message === 'string'
  ) {
    return (error as { message: string }).message;
  }

  return undefined;
};

const toTaskFailure = (error: unknown): TaskFailure =>
  isTaskFailure(error)
    ? error
    : ((getErrorMessage(error)
        ? extractStructuredTaskFailure(getErrorMessage(error) as string)
        : null) ??
      createTaskWorkflowFailure('task_failed', 'Task failed.', {
        cause: error instanceof Error ? error.message : String(error),
      }));

const runTaskEffect = async <TValue>(effect: Effect.Effect<TValue, TaskFailure>) => {
  const result = await Effect.runPromise(effect.pipe(Effect.either));

  if (result._tag === 'Left') {
    throw result.left;
  }

  return result.right;
};

export const createVercelWorkflowTaskExecutor = ({
  taskRunStore,
  getTaskDefinition,
  createExecutionContext,
  events,
  writeProgressEvent,
  writeResultEvent,
}: VercelWorkflowTaskExecutorOptions) => {
  const loadTaskRunSource = (ref: TaskRunIdentity) => runTaskEffect(taskRunStore.loadSource(ref));

  const updateTaskRun = async (ref: TaskRunIdentity, patch: Partial<TaskRunSource>) => {
    if (!taskRunStore.updateIfStatus) return runTaskEffect(taskRunStore.update(ref, patch));
    const snapshot = await runTaskEffect(
      updateVercelTask(taskRunStore, ref, isActiveVercelTask, () => patch),
    );
    if (snapshot) return snapshot;
    throw createTaskWorkflowFailure('task_execution_stopped', 'Task run is no longer active.');
  };

  const withExecutionContext = async <TValue>(
    ref: TaskRunIdentity,
    execute: () => Promise<TValue>,
  ) => {
    if (!createExecutionContext) return execute();
    const source = await loadTaskRunSource(ref);
    const context = createExecutionContext(source);
    return context ? serverContext.run(context, execute) : execute();
  };

  const writeProgress = async (runId: string, progress: NonNullable<TaskSnapshot['progress']>) => {
    if (!writeProgressEvent) {
      return;
    }

    try {
      await writeProgressEvent(runId, progress);
    } catch {
      // The durable task run store is the source of truth; workflow streams are telemetry.
    }
  };

  const writeResult = async (runId: string, result: unknown) => {
    if (!writeResultEvent) {
      return;
    }

    try {
      await writeResultEvent(runId, result);
    } catch {
      // The durable task run store is the source of truth; workflow streams are telemetry.
    }
  };

  const createTaskContext = (
    source: TaskRunSource,
    task: TaskDefinition<unknown, unknown>,
    runStep: VercelTaskStepRunner,
  ): TaskContext => {
    const ref = {
      taskId: source.taskId,
      runId: source.runId,
    };

    return {
      ...ref,
      ...(source.subject ? { subject: source.subject } : {}),
      trigger: source.trigger,
      createdAt: source.createdAt,
      interact: {
        choice: () => Effect.fail(taskInteractionUnavailableFailure(ref)),
        input: () => Effect.fail(taskInteractionUnavailableFailure(ref)),
        approval: () => Effect.fail(taskInteractionUnavailableFailure(ref)),
      },
      progress: progress =>
        Effect.flatMap(validateTaskProgress(task, progress), parsedProgress =>
          Effect.tryPromise({
            try: async () => {
              const snapshot = await updateTaskRun(ref, {
                status: 'running',
                progress: parsedProgress,
                updatedAt: now(),
              });
              await writeProgress(ref.runId, parsedProgress);
              return snapshot;
            },
            catch: toTaskFailure,
          }),
        ),
      sleep: milliseconds =>
        Effect.tryPromise({
          try: () => workflowSleep(milliseconds),
          catch: toTaskFailure,
        }),
      step: <TInput, TResult>(stepOrName: string | { id: string }, stepInput: TInput) =>
        Effect.tryPromise({
          try: async () => {
            const stepName = typeof stepOrName === 'string' ? stepOrName : stepOrName.id;

            return (await runStep({
              ...ref,
              stepName,
              input: stepInput,
            })) as TResult;
          },
          catch: toTaskFailure,
        }),
    };
  };

  const runTaskStepInContext = async (
    input: VercelTaskStepWorkflowInput,
    runStep: VercelTaskStepRunner,
  ) => {
    const task = getTaskDefinition(input.taskId);

    if (!task) {
      throw createTaskWorkflowFailure('task_not_registered', 'Task is not registered.', {
        taskId: input.taskId,
      });
    }

    const step = task.steps?.[input.stepName];

    if (!step) {
      throw createTaskWorkflowFailure('task_step_not_found', 'Task step is not registered.', {
        taskId: input.taskId,
        stepName: input.stepName,
      });
    }

    const source = await loadTaskRunSource(input);
    const context = createTaskContext(source, task, runStep);
    const parsedInput = await runTaskEffect(validateTaskStepInput(input.taskId, step, input.input));
    const output = await runTaskEffect(step.run(parsedInput, context));

    return runTaskEffect(validateTaskStepOutput(input.taskId, step, output));
  };

  const persistExecutionState = (ref: TaskRunIdentity, state: TaskExecutionState) =>
    updateTaskRun(ref, {
      status: 'running',
      checkpoint: { version: 1, state },
      updatedAt: now(),
    });

  const resumeTimer = async (
    ref: TaskRunIdentity,
    timer: VercelTaskTimer,
    state: TaskExecutionState,
  ) => {
    await workflowSleep(new Date(timer.dueAtMs));
    return runTaskEffect(claimVercelTaskTimer(taskRunStore, ref, timer, state));
  };

  const completeExplicitTask = async (
    task: TaskDefinition<unknown, unknown>,
    ref: TaskRunIdentity,
    result: unknown,
  ) => {
    const parsedResult = await runTaskEffect(validateTaskOutput(task, result));
    const completedAt = now();
    await updateTaskRun(ref, {
      status: 'completed',
      result: parsedResult,
      checkpoint: undefined,
      completedAt,
      updatedAt: completedAt,
    });
    await writeResult(ref.runId, parsedResult);
    return parsedResult;
  };

  const waitForInteraction = async (
    task: TaskDefinition<unknown, unknown>,
    ref: TaskRunIdentity,
    state: TaskExecutionState,
    request: TaskExecutionInteractionRequest,
  ) => {
    const persisted = await loadTaskRunSource(ref);
    const interactionId = vercelInteractionId(ref, state, request);
    const existing = persisted.checkpoint?.interaction;
    const interaction =
      existing?.id === interactionId
        ? existing
        : await runTaskEffect(
            materializeTaskExecutionInteraction(ref, request, { id: interactionId }),
          );
    const hook = createHook<TaskInteractionResponse>({
      token: vercelInteractionHookToken(ref, interaction.id),
    });

    try {
      const conflict = await hook.getConflict();
      if (conflict) {
        throw invalidTaskDefinitionFailure(
          task.id,
          'Vercel Workflow interaction hook is owned by another workflow run.',
          { interactionId: interaction.id, workflowRunId: conflict.runId },
        );
      }
      if (persisted.checkpoint?.response?.interactionId !== interaction.id) {
        await updateTaskRun(ref, {
          status: 'waiting',
          checkpoint: { version: 1, state, interaction },
          updatedAt: now(),
        });
      }
      const response = cloneJson(await hook);
      await runTaskEffect(validateTaskInteractionResponse(ref, interaction, response));
      return response;
    } finally {
      hook.dispose();
    }
  };

  const waitForEvent = (
    ref: TaskRunIdentity,
    state: TaskExecutionState,
    request?: TaskEventWaitRequest,
  ) => {
    if (!events) {
      throw createTaskWorkflowFailure(
        'task_event_runtime_unavailable',
        'A durable Event Runtime is required for Task Event waits.',
        { eventId: request?.declaration.id },
      );
    }
    return waitForVercelWorkflowEvent({
      ref,
      state,
      request,
      store: {
        loadSource: waitRef => taskRunStore.loadSource(waitRef),
        claimEvent: (waitRef, waitId, checkpoint) =>
          taskRunStore.claimEvent(waitRef, waitId, checkpoint),
        cancelEvent: (waitRef, waitId, status, error) =>
          taskRunStore.cancelEvent(waitRef, waitId, status, error),
        update: (waitRef, patch) =>
          Effect.tryPromise({
            try: () => updateTaskRun(waitRef, patch),
            catch: toTaskFailure,
          }),
      },
      events,
      sleep: workflowSleep,
    });
  };

  const executeExplicitState = async (
    task: TaskDefinition<unknown, unknown>,
    ref: TaskRunIdentity,
    input: unknown,
    context: TaskContext,
    state: TaskExecutionState,
    response?: TaskInteractionResponse,
    event?: EventOccurrence,
  ): Promise<unknown> => {
    if (taskRunStore.updateIfStatus && !isActiveVercelTask(await loadTaskRunSource(ref))) {
      throw createTaskWorkflowFailure('task_execution_stopped', 'Task run is no longer active.');
    }
    const step = task.execution?.steps[state.step];
    if (!step) throw missingTaskStepFailure(task.id, state.step);
    const stimulusWasConsumed = response !== undefined || event !== undefined;
    const transition = await runTaskEffect(
      step.run({
        input,
        state,
        ...(response ? { response } : {}),
        ...(event ? { event } : {}),
        context,
      }),
    );

    if (transition.kind === 'complete') {
      return completeExplicitTask(task, ref, transition.result);
    }
    if (!isTaskExecutionState(transition.state)) {
      throw invalidTaskDefinitionFailure(
        task.id,
        'Explicit execution step returned an invalid JSON-safe state.',
        { stepId: state.step },
      );
    }
    const nextState = cloneJson(transition.state) as TaskExecutionState;
    if (transition.kind === 'timer') {
      const dueAt = new Date(transition.dueAt);
      if (!Number.isFinite(dueAt.getTime()) || dueAt.toISOString() !== transition.dueAt) {
        throw invalidTaskDefinitionFailure(task.id, 'A Task timer requires a UTC ISO instant.', {
          stepId: state.step,
        });
      }
      const timer = createVercelTaskTimer(dueAt.getTime());
      const waiting = await runTaskEffect(parkVercelTaskTimer(taskRunStore, ref, nextState, timer));
      return waiting && (await resumeTimer(ref, timer, nextState))
        ? executeExplicitState(task, ref, input, context, nextState)
        : undefined;
    }
    if (transition.kind === 'event') {
      const result = await waitForEvent(ref, nextState, transition.event);
      return result.kind === 'resumed'
        ? executeExplicitState(task, ref, input, context, nextState, undefined, result.occurrence)
        : undefined;
    }
    if (transition.kind === 'continue') {
      await persistExecutionState(ref, nextState);
      return executeExplicitState(task, ref, input, context, nextState);
    }

    if (stimulusWasConsumed) {
      await persistExecutionState(ref, nextState);
    }
    const nextResponse = await waitForInteraction(task, ref, nextState, transition.interaction);
    return executeExplicitState(task, ref, input, context, nextState, nextResponse);
  };

  const runExplicitTask = async (
    task: TaskDefinition<unknown, unknown>,
    ref: TaskRunIdentity,
    runStep: VercelTaskStepRunner,
  ) => {
    const source = await loadTaskRunSource(ref);
    const context = createTaskContext(source, task, runStep);
    const parsedInput = await runTaskEffect(validateTaskInput(task, source.input));
    await updateTaskRun(ref, { input: parsedInput, updatedAt: now() });
    const initialState = source.checkpoint?.state ?? task.execution?.initial(parsedInput);
    if (!isTaskExecutionState(initialState)) {
      throw invalidTaskDefinitionFailure(
        task.id,
        'Explicit execution initial state must be a JSON-safe object with a step.',
        {},
      );
    }
    const state = cloneJson(initialState) as TaskExecutionState;
    const timer = source.checkpoint?.timer;
    if (source.status === 'waiting' && timer) {
      if (timer.id === undefined) {
        throw createTaskWorkflowFailure(
          'task_timer_unavailable',
          'The persisted Vercel Task timer has no identity.',
        );
      }
      if (!(await resumeTimer(ref, { id: timer.id, dueAtMs: timer.dueAtMs }, state)))
        return undefined;
    }
    if (source.status === 'waiting' && source.checkpoint?.eventWait) {
      const result = await waitForEvent(ref, state);
      return result.kind === 'resumed'
        ? executeExplicitState(task, ref, parsedInput, context, state, undefined, result.occurrence)
        : undefined;
    }
    return executeExplicitState(
      task,
      ref,
      parsedInput,
      context,
      state,
      source.checkpoint?.response,
      source.checkpoint?.eventOccurrence,
    );
  };

  const runTaskInContext = async (
    input: VercelTaskWorkflowInput,
    runStep: VercelTaskStepRunner,
  ) => {
    const task = getTaskDefinition(input.taskId);

    if (!task) {
      throw createTaskWorkflowFailure('task_not_registered', 'Task is not registered.', {
        taskId: input.taskId,
      });
    }

    const ref = {
      taskId: input.taskId,
      runId: input.runId,
    };
    const existing = await loadTaskRunSource(ref);
    if (existing.status === 'failed') {
      throw createTaskWorkflowFailure(
        existing.error?.code ?? 'task_failed',
        existing.error?.message ?? 'Task failed.',
      );
    }
    if (!isActiveVercelTask(existing)) return existing.result;
    if (existing.status !== 'waiting') {
      const startedAt = now();
      await updateTaskRun(ref, {
        status: 'running',
        startedAt,
        updatedAt: startedAt,
      });
    }

    try {
      if (task.execution) {
        return await runExplicitTask(task, ref, runStep);
      }
      const source = await loadTaskRunSource(ref);
      const context = createTaskContext(source, task, runStep);
      const parsedInput = await runTaskEffect(validateTaskInput(task, source.input));
      await updateTaskRun(ref, {
        input: parsedInput,
        updatedAt: now(),
      });
      const result = await runTaskEffect(task.run(parsedInput, context));
      const parsedResult = await runTaskEffect(validateTaskOutput(task, result));
      const completedAt = now();

      await updateTaskRun(ref, {
        status: 'completed',
        result: parsedResult,
        completedAt,
        updatedAt: completedAt,
      });
      await writeResult(ref.runId, parsedResult);

      return parsedResult;
    } catch (error) {
      const failure = toTaskFailure(error);
      const completedAt = now();

      await updateTaskRun(ref, {
        status: 'failed',
        completedAt,
        updatedAt: completedAt,
        error: {
          code: failure.reason,
          message: failure.message,
        },
      }).catch(() => undefined);
      throw failure;
    }
  };

  const runTaskStep = (input: VercelTaskStepWorkflowInput, runStep: VercelTaskStepRunner) =>
    withExecutionContext(input, () => runTaskStepInContext(input, runStep));

  const runTask = (input: VercelTaskWorkflowInput, runStep: VercelTaskStepRunner) =>
    withExecutionContext(input, () => runTaskInContext(input, runStep));

  return {
    runTask,
    runTaskStep,
  };
};
