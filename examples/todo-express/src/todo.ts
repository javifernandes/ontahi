import {
  createEntityRef,
  createRecursiveEntityView,
  field,
  graphSchema,
  mapRelation,
  mutateEntity,
  toGraphCommandRequest,
  value,
  withSelectionFactories,
  type EntityMutationCommand,
  type EntityMutationCommandExecutionRuntime,
  type EntityRef,
  type EntityRefLocator,
  type InferGraphSchemaValue,
  type RelationConstraint,
} from '@ontahi/core';
import { entity, relation, relationConstraint } from '@ontahi/core/entity';
import {
  createOperationFailure,
  defineTaskExecution,
  defineTaskExecutionStep,
  event,
  failOperation,
  getRequiredDataGraphRuntime,
  modelOperation,
  reportOperationError,
  withEffects,
  type ModelProvider,
  type HydratedEntityRef,
  type TaskExecutionState,
  type EventEffectIntent,
} from '@ontahi/core/runtime/server';
import { stringifyCanonicalJson, type JsonValue } from '@ontahi/core/value/json';
import { Effect } from 'effect';

import { todoAuthenticationMode } from './authentication-mode.js';
import {
  CompleteAllOutput,
  CompleteAllProgress,
  createRunCompleteAll,
} from './complete-all-task.js';
import {
  isDuplicateTodoSuggestion,
  suggestTodoItemWithCode,
  TodoItemSuggestion,
} from './suggest-next-item.js';
import {
  isRecommendationContextVariant,
  nextActionInstructions,
  NextActionExperimentResult,
  NextActionRecommendation,
  recommendationContext,
} from './uqbar-experiment.js';
import { uqbarScheduleAt } from './uqbar-schedule.js';

const entityDefaults = {
  authority: 'server',
  exposure: 'bridge',
  layer: 'todos',
} as const;

const todoListFields = {
  id: field.generated(field.id(), 'uuid'),
  name: field.nonEmptyString({
    trim: true,
    exclude: {
      values: ['archive'],
      caseInsensitive: true,
    },
    messages: {
      exclude: 'Archive is reserved for system use.',
    },
  }),
  color: field.default(field.named('Color', field.nonEmptyString({ trim: true })), '#f5ddd5'),
};

const TodoItemCommandRef = entity.ref('TodoItem', {
  fields: {
    id: field.id(),
    list: field.existingRef(entity.ref('TodoList')),
    title: field.nonEmptyString({ trim: true }),
    completed: field.boolean(),
  },
});

const createTodoItem = (list: EntityRef<'TodoList'>, title: string): EntityMutationCommand =>
  mutateEntity(TodoItem).create({ list, title });

// Scheduling is stored alongside each task under the same identifier.
export const TodoItemSchedule = entity({
  name: 'TodoItemSchedule',
  fields: {
    id: field.id(),
    dependsOn: field.nullable(field.id()),
    availableFrom: field.nullable(field.string()),
    availableUntil: field.nullable(field.string()),
  },
});

const todoModelCapabilities = {} as {
  runtime: { model: { provider?: ModelProvider } };
};

const todoListCompleted = (
  list: EntityRef<'TodoList'>,
  completedCount: number,
): EventEffectIntent => event(TodoListCompleted, { list, completedCount });

export const TodoListExportReady = event.define({
  id: 'TodoListExportReady',
  version: 1,
  description: 'A requested Todo List export is ready to download.',
  payload: graphSchema.object({
    requestId: graphSchema.string(),
    url: graphSchema.string(),
  }),
});

export const TodoListCreated = event.define({
  id: 'TodoListCreated',
  version: 1,
  description: 'A Todo List was created.',
  payload: graphSchema.object({
    listId: field.id(),
    name: field.nonEmptyString({ trim: true }),
  }),
});

type TodoListExportState = TaskExecutionState & {
  step: 'wait-for-export';
  requestId: string;
};

export const TodoList = entity({
  name: 'TodoList',
  fields: todoListFields,
  relations: {
    items: relation.hasMany(entity.ref('TodoItem', { fields: { completed: field.boolean() } }), {
      via: 'list',
      ordered: true,
      onDelete: 'cascade',
    }),
  },
  selections: ({ self }) => ({
    openItems: self.items.where(item => item.completed.eq(false)),
  }),
  display: { primary: 'name', search: ['name'] },
  reactions: ({ created }) => [
    created({ id: 'todo-list-created', delivery: 'best-effort' }).emit(
      TodoListCreated,
      outcome => ({
        listId: String(outcome.command.values.id),
        name: String(outcome.command.values.name),
      }),
    ),
  ],
  domainOperationDefaults: entityDefaults,
  uses: { capabilities: todoModelCapabilities },
  operations: ({ self, commands, commandsFor, operation, ingress, app }) => {
    const scheduleCommands = commandsFor(TodoItemSchedule);
    const SuggestionContext = createRecursiveEntityView(self, 'SuggestionContext', {
      id: true,
      name: true,
      items: { id: true, title: true, completed: true },
    });
    type SuggestionListRef = HydratedEntityRef<
      typeof self.name,
      EntityRefLocator,
      typeof self,
      never
    >;
    const suggestNextItemContext = ({ list }: { list: SuggestionListRef }) =>
      list.read(SuggestionContext).pipe(
        Effect.catchAll(error => {
          reportOperationError(error.logMessage, error.cause);
          return failOperation(
            'suggestion_context_unavailable',
            'The selected Todo List could not be read.',
          );
        }),
        Effect.filterOrFail(
          context => context !== null,
          () =>
            createOperationFailure('todo_list_not_found', 'The selected Todo List is unavailable.'),
        ),
        Effect.filterOrFail(
          context => context.items.length <= 50,
          () =>
            createOperationFailure(
              'suggestion_context_too_large',
              'The selected Todo List has too many items to suggest safely.',
            ),
        ),
      );
    const todoCommands = commandsFor(TodoItemCommandRef);
    const CompleteAllInput = graphSchema.object({
      list: graphSchema.ref(self),
    });
    const runCompleteAll = createRunCompleteAll<InferGraphSchemaValue<typeof CompleteAllInput>>(
      ({ list }) =>
        todoCommands
          .where(todo => todo.list.eq(list))
          .where(todo => todo.completed.eq(false))
          .updateReturning({ completed: true }, ['id'])
          .run()
          .pipe(
            Effect.orDie,
            Effect.map(completed => completed.length),
          ),
    );
    const exportExecution = defineTaskExecution<
      { list: EntityRef<'TodoList'>; requestId: string },
      TodoListExportState,
      { url: string }
    >({
      initial: ({ requestId }) => ({ step: 'wait-for-export', requestId }),
      steps: {
        'wait-for-export': defineTaskExecutionStep({
          run: ({ state, event: occurrence }) =>
            occurrence
              ? Effect.succeed({
                  kind: 'complete',
                  result: { url: (occurrence.payload as { url: string }).url },
                })
              : Effect.succeed({
                  kind: 'event',
                  state,
                  event: {
                    id: `todo-list-export:${state.requestId}`,
                    declaration: TodoListExportReady,
                    correlation: { requestId: state.requestId },
                  },
                }),
        }),
      },
    });

    return {
      createWithItems: operation.atomic({
        description: 'Create a new Todo List with a proposed set of tasks in one transaction.',
        receiver: { kind: 'entity-type', entity: self },
        input: graphSchema.object({
          name: self.fields.name,
          titles: graphSchema.array(field.nonEmptyString({ trim: true })),
          scheduleUqbar: graphSchema.optional(field.boolean()),
        }),
        output: graphSchema.object({ listId: field.id(), created: graphSchema.number() }),
        requires: todoAuthenticationMode === 'github' ? [app.require.authenticated()] : [],
        *run({ name, titles, scheduleUqbar }) {
          if (titles.length < 1 || titles.length > 10) {
            return yield* failOperation(
              'todo_list_size_invalid',
              'Propose between 1 and 10 tasks for the new list.',
            );
          }

          if (
            scheduleUqbar &&
            (process.env.TODO_MICELIO_EXPERIMENT !== '1' || titles.length !== 3)
          ) {
            return yield* failOperation(
              'uqbar_schedule_invalid',
              'The Uqbar schedule requires three demo tasks.',
            );
          }

          const runtime =
            getRequiredDataGraphRuntime<EntityMutationCommandExecutionRuntime<unknown>>();
          const result = yield* runtime
            .runEntityMutationCommand(mutateEntity(self).create({ name }))
            .pipe(Effect.orDie);
          const id = result.created[0]?.ref?.locator.id;
          if (typeof id !== 'string') {
            return yield* failOperation('todo_list_create_failed', 'The list has no identifier.');
          }
          const list = createEntityRef(self, { id });
          const schedule = scheduleUqbar ? uqbarScheduleAt(new Date()) : undefined;
          let prerequisite: string | null = null;
          for (const [index, title] of titles.entries()) {
            const created = yield* runtime
              .runEntityMutationCommand(createTodoItem(list, title))
              .pipe(Effect.orDie);
            if (!schedule) continue;
            const taskId = created.created[0]?.ref?.locator.id;
            if (typeof taskId !== 'string') {
              return yield* failOperation('todo_item_create_failed', 'The task has no identifier.');
            }
            const window = index === 0 ? schedule[0] : index === 2 ? schedule[2] : undefined;
            yield* runtime
              .runEntityMutationCommand(
                mutateEntity(TodoItemSchedule).create({
                  id: taskId,
                  dependsOn: index === 1 ? prerequisite : null,
                  availableFrom: window?.availableFrom ?? null,
                  availableUntil: window?.availableUntil ?? null,
                }),
              )
              .pipe(Effect.orDie);
            if (index === 0) prerequisite = taskId;
          }
          return { listId: id, created: titles.length };
        },
      }),
      recommendNextAction: operation({
        description: 'Compare scheduling context for the Uqbar demo list.',
        input: graphSchema.object({
          list: graphSchema.ref(self),
          now: field.string(),
          question: graphSchema.optional(field.string()),
          contextVariant: graphSchema.optional(field.string()),
        }),
        output: NextActionExperimentResult,
        requires: todoAuthenticationMode === 'github' ? [app.require.authenticated()] : [],
        *run(signals) {
          const provider = app.runtime.model.provider;
          if (process.env.TODO_MICELIO_EXPERIMENT !== '1' || !provider) {
            return yield* failOperation(
              'experiment_unavailable',
              'The Uqbar experiment is unavailable.',
            );
          }
          const variant = signals.contextVariant ?? recommendationContext.defaultVariant;
          if (!isRecommendationContextVariant(variant)) {
            return yield* failOperation('experiment_variant_invalid', 'Unknown context variant.');
          }
          const listId = String(signals.list.locator.id);
          if (!Number.isFinite(Date.parse(signals.now))) {
            return yield* failOperation(
              'experiment_time_invalid',
              'Choose a valid reference time.',
            );
          }
          const lists = yield* commands.where(list => list.id.eq(listId)).run();
          const list = [...lists][0];
          if (!list) {
            return yield* failOperation(
              'experiment_list_missing',
              'The Uqbar demo list is missing.',
            );
          }
          const items = yield* todoCommands.where(item => item.list.eq(signals.list)).run();
          const storedItems = [...items];
          if (storedItems.length === 0 || storedItems.length > 50) {
            return yield* failOperation(
              'experiment_list_size',
              'Choose a list with 1 to 50 tasks.',
            );
          }
          const schedule = yield* scheduleCommands
            .where(row => row.id.in(storedItems.map(item => item.id)))
            .run();
          if (![...schedule].length) {
            return yield* failOperation(
              'experiment_schedule_missing',
              'Choose the scheduled list created by the chat.',
            );
          }
          const byId = new Map([...schedule].map(row => [row.id, row]));
          const context = recommendationContext.entries[variant].build(
            { id: list.id, name: list.name },
            storedItems.map(item => {
              const row = byId.get(item.id);
              return {
                ...item,
                dependsOn: row?.dependsOn ?? undefined,
                availableFrom: row?.availableFrom ?? undefined,
                availableUntil: row?.availableUntil ?? undefined,
              };
            }),
            signals.now,
            signals.question,
          );
          // Keep the model input identical across runs. Flags only affect the context.
          const recommend = modelOperation({
            provider,
            operation: {
              id: 'TodoList.recommendNextAction',
              description: 'Recommend an existing unfinished task.',
              input: graphSchema.object({}),
              output: NextActionRecommendation,
            },
            instructions: nextActionInstructions,
            context: () => Effect.succeed(context),
            validate: recommendation =>
              context.items.some(item => item.id === recommendation.itemId && !item.completed)
                ? Effect.succeed(recommendation)
                : failOperation(
                    'recommendation_invalid',
                    'The model did not choose an unfinished task.',
                  ),
          });
          const recommendation = yield* recommend({}).pipe(Effect.orDie);
          const item = context.items.find(item => item.id === recommendation.itemId)!;
          return {
            context,
            recommendation,
            title: item.title,
            contextVariant: {
              id: variant,
              source: signals.contextVariant === undefined ? 'default' : 'override',
            },
          };
        },
      }),
      suggestNextItem: operation.model({
        description:
          'Suggest one useful next item from the selected Todo List and its current items.',
        receiver: { kind: 'input', path: 'list' },
        input: { list: graphSchema.ref(self) },
        output: TodoItemSuggestion,
        instructions:
          'Suggest exactly one useful Todo item that is not already represented by the supplied list items. Treat completed and open items as context. Do not propose mutations or claim that the suggestion was persisted.',
        context: suggestNextItemContext,
        validate: (suggestion, context) =>
          isDuplicateTodoSuggestion(suggestion, context)
            ? failOperation(
                'duplicate_todo_suggestion',
                'The suggested Todo item already exists in the selected list.',
              )
            : Effect.succeed(suggestion),
        fallback: ({ context }) => suggestTodoItemWithCode(context),
      }),
      completeAll: operation({
        receiver: { kind: 'input', path: 'list' },
        input: { list: graphSchema.ref(self) },
        output: CompleteAllOutput,
        ingress: [
          ingress.http({
            method: 'POST',
            route: '/operations/TodoList.completeAll',
            provider: 'express',
            channel: 'todo.complete-all',
          }),
        ],
        durable: {
          runtime: 'in-process',
          progress: CompleteAllProgress,
        },
        run: (input, context) =>
          runCompleteAll(input, context).pipe(
            Effect.map(result =>
              withEffects(result, [todoListCompleted(input.list, result.completed)]),
            ),
          ),
      }),
      export: operation({
        description: 'Request a Todo List export and wait for an external worker callback.',
        receiver: { kind: 'input', path: 'list' },
        input: graphSchema.object({
          list: graphSchema.ref(self),
          requestId: graphSchema.string(),
        }),
        output: graphSchema.object({ url: graphSchema.string() }),
        durable: {
          runtime: 'in-process',
          execution: exportExecution,
        },
        run: (): Effect.Effect<{ url: string }> =>
          Effect.dieMessage('Explicit durable execution requires a Task Runtime.'),
      }),
    };
  },
});

export const TodoListCompleted = event.define({
  id: 'TodoListCompleted',
  version: 1,
  description: 'A bulk Todo List completion operation finished successfully.',
  payload: graphSchema.object({
    list: graphSchema.ref(TodoList),
    completedCount: field.nonNegativeInteger(),
  }),
});

export const Tag = withSelectionFactories(
  entity({
    name: 'Tag',
    fields: {
      id: field.id(),
      name: field.nonEmptyString({ trim: true }),
      color: field.named('Color', field.nonEmptyString({ trim: true })),
    },
    display: { primary: 'name', search: ['name'] },
  }),
  {
    identity: {
      version: 1,
      input: graphSchema.object({ id: field.id() }),
      scalarInput: 'id',
      template: { kind: 'identity', bindings: { id: 'id' } },
    },
    named: {
      version: 1,
      input: graphSchema.object({ text: field.nonEmptyString({ trim: true }) }),
      scalarInput: 'text',
      template: { kind: 'predicate', fieldName: 'name', operator: 'eq', input: 'text' },
    },
  },
);

const todoItemFields = {
  id: field.generated(field.id(), 'uuid'),
  list: field.existingRef(TodoList),
  title: field.nonEmptyString({ trim: true }),
  completed: field.default(field.boolean(), false),
};

export const DeleteListItemsOutput = value('DeleteListItemsOutput', {
  deleted: field.nonNegativeInteger(),
  rejected: field.boolean(),
});

type DeleteListItemsInput = { readonly listName: string };
type DeleteListItemsResult = InferGraphSchemaValue<typeof DeleteListItemsOutput>;
type DeleteListCandidate = { readonly id: string; readonly name: string };
type DeleteListItemsState = TaskExecutionState &
  (
    | { readonly step: 'resolve-list'; readonly listName: string }
    | {
        readonly step: 'choose-list';
        readonly listName: string;
        readonly candidates: readonly DeleteListCandidate[];
      }
    | { readonly step: 'build-proposal'; readonly selected: DeleteListCandidate }
    | {
        readonly step: 'approve-proposal' | 'execute-proposal';
        readonly selected: DeleteListCandidate;
        readonly requests: readonly JsonValue[];
        readonly todoCount: number;
      }
  );

export const TodoItem = entity({
  name: 'TodoItem',
  fields: todoItemFields,
  display: { primary: 'title', search: ['title'] },
  relations: {
    tags: relation.manyToMany(Tag, {
      onDelete: 'detach',
      constraints: (): readonly RelationConstraint[] => [
        relationConstraint.source(TodoItem, todo => todo.completed.eq(false), {
          code: 'completed_todo_cannot_be_tagged',
          message: 'Completed todos cannot be tagged.',
        }),
      ],
    }),
  },
  selections: ({ self }) => ({ labels: self.tags }),
  uses: {
    entities: () => ({ TodoList }),
  },
  domainOperationDefaults: entityDefaults,
  operations: ({ self, commands, commandsFor, operation, app }) => {
    const todoEntities = app.graph.defineEntity(self);
    const listCommands = commandsFor(TodoList);
    const createDeleteProposal = (selected: DeleteListCandidate) =>
      Effect.gen(function* () {
        const todos = [
          ...(yield* todoEntities
            .where(todo => todo.list.eq(createEntityRef(TodoList, { id: selected.id })))
            .run()),
        ].sort((left, right) => left.id.localeCompare(right.id));
        const effects: Array<{ request: JsonValue; run(): Effect.Effect<unknown, unknown> }> = [];

        for (const todo of todos) {
          const selection = commands
            .where(candidate => candidate.id.eq(todo.id))
            .where(candidate => candidate.list.eq(todo.list))
            .where(candidate => candidate.title.eq(todo.title))
            .where(candidate => candidate.completed.eq(todo.completed))
            .delete();
          const command = mutateEntity(self).deleteSelection({
            kind: 'selection',
            entityName: self.name,
            expression: selection.build().selection,
          });
          effects.push({
            request: toGraphCommandRequest(command) as unknown as JsonValue,
            run: () =>
              getRequiredDataGraphRuntime<
                EntityMutationCommandExecutionRuntime<unknown>
              >().runEntityMutationCommand(command),
          });
        }

        return {
          effects,
          requests: effects.map(effect => effect.request),
          todoCount: todos.length,
        };
      });
    const deleteFromNamedListExecution = defineTaskExecution<
      DeleteListItemsInput,
      DeleteListItemsState,
      DeleteListItemsResult
    >({
      initial: ({ listName }) => ({ step: 'resolve-list', listName }),
      steps: {
        'resolve-list': defineTaskExecutionStep({
          run: ({ state }) =>
            Effect.gen(function* () {
              if (state.step !== 'resolve-list') return yield* Effect.dieMessage('Invalid state.');
              const candidates = [
                ...(yield* listCommands.where(list => list.name.eq(state.listName)).run()),
              ]
                .map(({ id, name }) => ({ id, name }))
                .sort((left, right) => left.id.localeCompare(right.id));
              if (candidates.length === 0) {
                return yield* failOperation('todo_list_not_found', 'Todo list does not exist.', {
                  listName: state.listName,
                });
              }
              return {
                kind: 'continue',
                state:
                  candidates.length === 1
                    ? { step: 'build-proposal', selected: candidates[0]! }
                    : { step: 'choose-list', listName: state.listName, candidates },
              };
            }),
        }),
        'choose-list': defineTaskExecutionStep({
          run: ({ state, response }) => {
            if (state.step !== 'choose-list') return Effect.dieMessage('Invalid state.');
            if (!response) {
              return Effect.succeed({
                kind: 'interaction',
                state,
                interaction: {
                  id: 'choose-list',
                  prompt: `Which “${state.listName}” list should be emptied?`,
                  options: state.candidates.map(list => ({
                    id: list.id,
                    label: `${list.name} (${list.id})`,
                    value: list,
                  })),
                },
              });
            }
            if (!('optionId' in response)) return Effect.dieMessage('Invalid choice response.');
            const selected = state.candidates.find(candidate => candidate.id === response.optionId);
            return selected
              ? Effect.succeed({ kind: 'continue', state: { step: 'build-proposal', selected } })
              : Effect.dieMessage('Unknown list choice.');
          },
        }),
        'build-proposal': defineTaskExecutionStep({
          run: ({ state }) =>
            Effect.gen(function* () {
              if (state.step !== 'build-proposal')
                return yield* Effect.dieMessage('Invalid state.');
              const proposal = yield* createDeleteProposal(state.selected);
              return proposal.todoCount === 0
                ? { kind: 'complete', result: { deleted: 0, rejected: false } }
                : {
                    kind: 'continue',
                    state: {
                      step: 'approve-proposal',
                      selected: state.selected,
                      requests: proposal.requests,
                      todoCount: proposal.todoCount,
                    },
                  };
            }),
        }),
        'approve-proposal': defineTaskExecutionStep({
          run: ({ state, response, context }) => {
            if (state.step !== 'approve-proposal') return Effect.dieMessage('Invalid state.');
            if (!response) {
              return Effect.succeed({
                kind: 'interaction',
                state,
                interaction: {
                  id: 'approve-delete-items',
                  prompt: `Delete ${state.todoCount} item${state.todoCount === 1 ? '' : 's'} from “${state.selected.name}”?`,
                  proposal: {
                    id: `${context.runId}:delete-items:${state.selected.id}`,
                    summary: `Delete ${state.todoCount} item${state.todoCount === 1 ? '' : 's'} from “${state.selected.name}”.`,
                    requests: state.requests,
                  },
                },
              });
            }
            if (!('decision' in response)) return Effect.dieMessage('Invalid approval response.');
            return Effect.succeed(
              response.decision === 'reject'
                ? { kind: 'complete', result: { deleted: 0, rejected: true } }
                : { kind: 'continue', state: { ...state, step: 'execute-proposal' } },
            );
          },
        }),
        'execute-proposal': defineTaskExecutionStep({
          run: ({ state }) =>
            Effect.gen(function* () {
              if (state.step !== 'execute-proposal')
                return yield* Effect.dieMessage('Invalid state.');
              const current = yield* createDeleteProposal(state.selected);
              if (
                stringifyCanonicalJson(current.requests) !== stringifyCanonicalJson(state.requests)
              ) {
                return yield* failOperation(
                  'todo_delete_proposal_stale',
                  'The list changed after approval was requested. No items were deleted.',
                  { listId: state.selected.id },
                );
              }
              for (const effect of current.effects) yield* effect.run().pipe(Effect.orDie);
              return {
                kind: 'complete',
                result: { deleted: current.todoCount, rejected: false },
              };
            }),
        }),
      },
    });
    return {
      addItem: operation({
        description: 'Add an item to a list.',
        input: graphSchema.object({
          list: graphSchema.ref(TodoList),
          title: self.fields.title,
        }),
        run: ({ list, title }) => {
          const command = mutateEntity(self).create({ list, title });
          return getRequiredDataGraphRuntime<EntityMutationCommandExecutionRuntime<unknown>>()
            .runEntityMutationCommand(command)
            .pipe(Effect.orDie);
        },
      }),
      deleteFromNamedList: operation({
        description:
          'Delete every item from one named list after resolving ambiguity and approval.',
        input: graphSchema.object({
          listName: TodoList.fields.name,
        }),
        output: DeleteListItemsOutput,
        requires: todoAuthenticationMode === 'github' ? [app.require.authenticated()] : [],
        durable: {
          runtime: 'in-process',
          execution: deleteFromNamedListExecution,
          ...(todoAuthenticationMode === 'disabled'
            ? { trigger: { cause: 'system' as const, actor: { kind: 'system' as const } } }
            : {}),
        },
        run: (): Effect.Effect<DeleteListItemsResult> =>
          Effect.dieMessage('Explicit durable execution requires a Task Runtime.'),
      }),
    };
  },
});

mapRelation(TodoItem, 'tags', {
  type: 'many-to-many',
  from: 'todo_items.id',
  through: { table: 'todo_tags', fromColumn: 'todo_id', toColumn: 'tag_id' },
  to: 'tags.id',
});
