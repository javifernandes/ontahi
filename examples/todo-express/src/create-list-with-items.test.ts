import { createInMemoryDataGraphStorage } from '@ontahi/core';
import { ontahi, withInvocationContext } from '@ontahi/core/runtime/server';
import { Effect } from 'effect';
import { afterEach, expect, it, vi } from 'vitest';

import {
  Tag,
  TodoItem,
  TodoItemSchedule,
  TodoList,
  TodoListCompleted,
  TodoListCreated,
  TodoListExportReady,
} from './todo.js';

const principal = { subject: 'local-test', kind: 'user' as const };
afterEach(() => vi.unstubAllEnvs());

it('rolls back the list, first task and its schedule if a later task fails', async () => {
  vi.stubEnv('TODO_MICELIO_EXPERIMENT', '1');
  const storage = createInMemoryDataGraphStorage();
  const createRuntime = storage.createRuntime;
  const rejectItem = vi.fn(() => Effect.dieMessage('Simulated item write failure.'));
  const failingItem = 'Ensayar la demo';
  const app = ontahi({
    entities: [TodoList, TodoItem, Tag, TodoItemSchedule],
    events: [TodoListCreated, TodoListCompleted, TodoListExportReady],
    capabilities: { runtime: { model: { provider: undefined } } },
    storage: {
      ...storage,
      createRuntime: (): ReturnType<typeof createRuntime> => {
        const runtime = createRuntime();
        return {
          ...runtime,
          transaction: work =>
            runtime.transaction(transaction =>
              work({
                ...transaction,
                runEntityMutationCommand: command =>
                  command.entityName === 'TodoItem' &&
                  command.action === 'create' &&
                  command.values.title === failingItem
                    ? rejectItem()
                    : transaction.runEntityMutationCommand(command),
              }),
            ),
        };
      },
    },
  });

  const result = await withInvocationContext({ principal }, () =>
    app.invokeOperation(app.graph.entities.TodoList.domain.createWithItems, {
      name: 'Preparar Uqbar',
      titles: ['Confirmar el proyector', failingItem, 'Pulir la portada'],
      scheduleUqbar: true,
    }),
  );

  expect(rejectItem).toHaveBeenCalledOnce();
  expect(result.ok).toBe(false);
  expect(storage.dataset.TodoList ?? []).toEqual([]);
  expect(storage.dataset.TodoItem ?? []).toEqual([]);
  expect(storage.dataset.TodoItemSchedule ?? []).toEqual([]);
});
