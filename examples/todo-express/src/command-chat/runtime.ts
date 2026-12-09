import { createEntityRef, isEntityRef, safeParseGraphSchema } from '@ontahi/core';
import {
  createApplicationModelCommandRuntime,
  getCurrentInvocationContext,
  ModelInterpretationError,
  type CreateTaskBackedModelCommandRuntimeOptions,
  type GraphCommandableOntahiApplication,
  type GraphReadableOntahiApplication,
  type ModelProvider,
  type OntahiApplication,
} from '@ontahi/core/runtime/server';
import { isJsonValue } from '@ontahi/core/value/json';
import { isRecord } from '@ontahi/core/value/object';

import { todoAuthenticationMode } from '../authentication-mode.js';
import { todoItemMutationPolicy, todoListMutationPolicy } from '../todo-command-policies.js';
import { isTodoListCreationResult } from '../todo-list-creation-result.js';
import {
  todoItemReadPolicy,
  todoListReadPolicy,
  type TodoGraphReadAuthority,
} from '../todo-read-policies.js';
import { TodoItem, TodoList } from '../todo.js';
import { isRecommendationContextVariant, NextActionExperimentResult } from '../uqbar-experiment.js';
import { uqbarScheduleNotes } from '../uqbar-schedule-notes.js';

import { todoCommandInstructions, uqbarSchedulingInstructions } from './bindings.js';
import { readTodoModelContext, type TodoModelContext } from './context.js';
import { todoGraphCommands } from './graph-commands.js';
import { todoGraphReadPresentation } from './graph-reads.js';

export const todoModelApproval: NonNullable<
  CreateTaskBackedModelCommandRuntimeOptions['approval']
> = (request, input) => {
  if (request.kind !== 'invoke' || request.operationId !== 'TodoList.createWithItems')
    return undefined;

  const { name, titles, scheduleUqbar } = request.input as {
    name: string;
    titles: string[];
    scheduleUqbar?: boolean;
  };
  const spanish = input.language?.toLowerCase().startsWith('es');
  const notes = scheduleUqbar ? uqbarScheduleNotes(Boolean(spanish)) : [];
  return {
    prompt: spanish ? `¿Crear la lista «${name}»?` : `Create “${name}”?`,
    summary: titles
      .map((title, index) => `• ${title}${notes[index] ? ` · ${notes[index]}` : ''}`)
      .join('\n'),
  };
};

// Application composition only; orchestration lives in the Ontahi runtime.
export const createTodoModelRuntime = ({
  application,
  provider,
}: {
  application: OntahiApplication &
    Partial<GraphReadableOntahiApplication & GraphCommandableOntahiApplication>;
  provider: ModelProvider;
}) => {
  return createApplicationModelCommandRuntime<TodoGraphReadAuthority, TodoModelContext>({
    application,
    provider,
    graph: {
      authority: () => ({ principal: getCurrentInvocationContext()?.principal ?? null }),
      reads: [
        {
          policy: todoItemReadPolicy,
          narrow: { limit: 100 },
          presentation: ({ request, mode }) =>
            todoGraphReadPresentation('item', mode, request.language),
        },
        {
          policy: todoListReadPolicy,
          narrow: { limit: 100 },
          presentation: ({ request, mode }) =>
            todoGraphReadPresentation('list', mode, request.language),
        },
      ],
      commands: [
        {
          policies: [todoItemMutationPolicy, todoListMutationPolicy],
          expose: ({ request, data }) => todoGraphCommands(data, request.text, request.language),
        },
      ],
    },
    maxContextCharacters: process.env.TODO_MICELIO_EXPERIMENT === '1' ? 40_000 : undefined,
    instructions:
      process.env.TODO_MICELIO_EXPERIMENT === '1'
        ? `${todoCommandInstructions}

${uqbarSchedulingInstructions}`
        : todoCommandInstructions,
    formatHelp: (descriptions, request) =>
      `${request.language?.toLowerCase().startsWith('es') ? 'Podés:' : 'You can:'}\n${descriptions.map(description => `• ${description}`).join('\n')}`,
    authorize: () => {
      if (todoAuthenticationMode === 'github' && !getCurrentInvocationContext()?.principal)
        throw new ModelInterpretationError(
          'command_unauthorized',
          'Sign in before using command chat.',
        );
    },
    scope: async (request, signal, graph) => {
      if (!graph.read)
        throw new ModelInterpretationError('context_unavailable', 'Graph reads are unavailable.');
      const current = await readTodoModelContext(graph.read, signal);
      const supplied = isRecord(request.context) ? request.context.uqbarExperiment : undefined;
      const configured =
        process.env.TODO_MICELIO_EXPERIMENT === '1' &&
        isRecord(supplied) &&
        typeof supplied.listId === 'string' &&
        typeof supplied.now === 'string' &&
        Number.isFinite(Date.parse(supplied.now)) &&
        (supplied.contextVariant === undefined ||
          isRecommendationContextVariant(supplied.contextVariant))
          ? current.lists.find(list => list.id === supplied.listId)
          : undefined;
      const experiment =
        configured && isRecord(supplied)
          ? {
              list: createEntityRef(TodoList, { id: configured.id }),
              now: supplied.now,
              question: request.text,
              ...(isRecommendationContextVariant(supplied.contextVariant)
                ? { contextVariant: supplied.contextVariant }
                : {}),
            }
          : undefined;
      return {
        data: current,
        bindings: {
          ...(experiment
            ? {
                'TodoList.recommendNextAction': {
                  description:
                    'Recommend an actionable existing task when asked what to do, start, or tackle now. Use input {}. The selected list and its settings are supplied by the host. For requests to add or list tasks use the corresponding action.',
                  boundInput: experiment,
                  validate: () => undefined,
                  present: (output: unknown) => {
                    const parsed = safeParseGraphSchema(NextActionExperimentResult, output);
                    if (!parsed.success || !isJsonValue(parsed.data)) return undefined;
                    return {
                      message: `${parsed.data.title}. ${parsed.data.recommendation.reason}`,
                      operationOutput: parsed.data,
                    };
                  },
                },
              }
            : {}),
          'TodoList.createWithItems': {
            description:
              'Propose a new named list and up to 10 tasks for a goal. The user must approve before it is created.',
            validate: input =>
              Array.isArray(input.titles) && input.titles.length >= 1 && input.titles.length <= 10
                ? undefined
                : 'Provide between 1 and 10 task titles.',
            message: input =>
              request.language?.toLowerCase().startsWith('es')
                ? `Se creó «${input.name}» con sus tareas.`
                : `Created “${input.name}” with its tasks.`,
            present: output => {
              if (!isTodoListCreationResult(output)) return undefined;
              return {
                message: request.language?.toLowerCase().startsWith('es')
                  ? 'Se creó la lista con sus tareas.'
                  : 'The list and its tasks were created.',
                operationOutput: { listId: output.listId, created: output.created },
              };
            },
          },
          'TodoItem.addItem': {
            description: request.language?.toLowerCase().startsWith('es')
              ? 'Agregar un ítem a una lista.'
              : 'Add an item to a list.',
            validate: () => undefined,
            message: () =>
              request.language?.toLowerCase().startsWith('es') ? 'Ítem agregado.' : 'Item added.',
          },
          'TodoList.completeAll': {
            description: request.language?.toLowerCase().startsWith('es')
              ? 'Completar todas las tareas pendientes de una lista (por ejemplo: "completá todas las tareas de Inbox").'
              : 'Complete every unfinished item in one list (for example: "complete all tasks in Inbox").',
            validate: (input, context) => {
              const listRef = input.list;
              if (context?.kind === 'choice-option' || !isEntityRef(listRef)) return undefined;
              const selected = current.lists.find(list => list.id === listRef.locator.id);
              return selected &&
                current.lists.filter(list => list.name === selected.name).length > 1
                ? `The list name is ambiguous. Return status "application" with an "operation-application" for TodoList.completeAll, a Hole whose id is "list" in the list argument, and binding "list" as entity-match text ${JSON.stringify(selected.name)} so the user can choose. Do not return a graph-read application.`
                : undefined;
            },
            message: () =>
              request.language?.toLowerCase().startsWith('es')
                ? 'Se completaron los ítems de la lista.'
                : 'List items completed.',
          },
        },
        unresolved: current.complete
          ? undefined
          : request.language?.toLowerCase().startsWith('es')
            ? 'Los datos disponibles exceden el alcance del chat.'
            : 'The available data exceeds the command scope.',
        context: {
          ...(configured ? { recommendationList: configured.name } : {}),
          lists: current.lists.map(list => ({
            name: list.name,
            ref: createEntityRef(TodoList, { id: list.id }),
          })),
          items: current.items.map(item => ({
            title: item.title,
            ref: createEntityRef(TodoItem, { id: item.id }),
            completed: item.completed,
            list: current.lists.find(list => list.id === item.list.locator.id)?.name,
          })),
        },
        entityCandidates: [
          ...current.lists.map(list => ({
            ref: createEntityRef(TodoList, { id: list.id }),
            label: list.name,
          })),
          ...current.items.map(item => ({
            ref: createEntityRef(TodoItem, { id: item.id }),
            label: item.title,
          })),
        ],
      };
    },
  });
};
