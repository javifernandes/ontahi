import { Effect } from 'effect';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  compileQueryPlan,
  createInMemoryDataGraphStorage,
  createEntityRef,
  createRuntimeBoundDataGraphApi,
  defineGraphOperation,
  entity as defineEntitySchema,
  field,
  graphSchema,
  mapRelation,
  mutateEntity,
  query,
  Selection,
  toGraphCommandRequest,
  toGraphReadRequest,
  type GraphReadPolicy,
  type EntityMutationCommandExecutionRuntime,
  type InMemoryDataset,
  type RelationshipFact,
} from '../../data-graph/index.js';
import {
  createRuntimeProtocolRequest,
  RUNTIME_PROTOCOL_COMMITTED_MUTATIONS_CAPABILITY,
  toOperationProtocolRequest,
} from '../protocol/index.js';

import type { GraphCommandableOntahiApplication, OntahiApplicationBuilder } from './ontahi.js';
import { createApplicationRuntimeProtocol } from './runtime-protocol.js';

import {
  entity,
  createOperationInvocationDispatcher,
  createOperationFailure,
  createInMemoryTaskStorage,
  createSystemTaskTrigger,
  defineTaskExecution,
  defineTaskExecutionStep,
  entityModule,
  entityModuleWithCapabilities,
  getCurrentOperationExecutionAttempt,
  getRequiredDataGraphRuntime,
  inProcessTasks,
  ontahi,
  operationBinding,
  operationGroup,
  relation,
  relationConstraint,
  relationModule,
  type OntahiOperationGroupContext,
  valueRef,
} from './index.js';

describe('ontahi application composition root', () => {
  it('publishes only the target of a committed guarded update', async () => {
    const WorkspaceRef = defineEntitySchema('GuardedWorkspace', {
      id: field.id(),
      visible: field.boolean(),
    });
    const Membership = entity({
      name: 'GuardedMembership',
      fields: { id: field.id(), workspaceId: field.id() },
      relations: {
        workspace: relation.belongsTo(
          entity.ref('GuardedWorkspace', { fields: WorkspaceRef.fields }),
          { via: 'workspaceId' },
        ),
      },
    });
    const Workspace = entity({
      name: 'GuardedWorkspace',
      fields: WorkspaceRef.fields,
      operations: ({ commands, operation }) => ({
        updateVisibility: operation.atomic({
          exposure: 'bridge',
          bridge: {},
          input: graphSchema.object({ member: field.string(), rollback: field.boolean() }),
          output: field.boolean(),
          *run({ member, rollback }) {
            const target = createEntityRef(WorkspaceRef, { id: 'workspace-1' });
            const scope = Selection.where(Membership, row => row.id.eq(member)).through(
              'workspace',
            );
            yield* commands
              .where(row => row.id.eq('workspace-1'))
              .update({ visible: true })
              .guardedBy(target, scope)
              .run()
              .pipe(Effect.mapError(() => createOperationFailure('guard_denied', 'Guard denied.')));
            if (rollback)
              return yield* Effect.fail(
                createOperationFailure('rolled_back', 'Rollback requested.'),
              );
            return true;
          },
        }),
      }),
    });
    const dataset = {
      GuardedWorkspace: [{ id: 'workspace-1', visible: false }],
      GuardedMembership: [{ id: 'private-membership', workspaceId: 'workspace-1' }],
    };
    const application = ontahi({
      entities: [Workspace, Membership],
      storage: createInMemoryDataGraphStorage({ dataset }),
    });
    const protocol = createApplicationRuntimeProtocol({
      application,
      policies: [],
      projectCommittedMutations: mutations => mutations,
    });
    const invoke = (member: string, rollback: boolean) =>
      protocol.dispatcher(
        createRuntimeProtocolRequest({
          id: 'guarded-update',
          family: 'operation',
          body: toOperationProtocolRequest({
            kind: 'invoke',
            operationId: 'GuardedWorkspace.updateVisibility',
            input: { member, rollback },
          }),
          accepts: [RUNTIME_PROTOCOL_COMMITTED_MUTATIONS_CAPABILITY],
        }),
        { principal: null },
      );
    for (const [member, rollback] of [
      ['missing', false],
      ['private-membership', true],
    ] as const) {
      const result = await invoke(member, rollback);
      expect(result).toMatchObject({ body: { result: { ok: false } } });
      expect(JSON.stringify(result)).not.toContain('committedMutations');
      expect(dataset.GuardedWorkspace[0]?.visible).toBe(false);
    }
    const applied = await invoke('private-membership', false);
    expect(applied).toMatchObject({
      body: { result: { ok: true } },
      metadata: {
        committedMutations: {
          mutations: [
            {
              effect: {
                kind: 'selection-change',
                selection: {
                  entityName: 'GuardedWorkspace',
                  expression: { kind: 'references', refs: [{ locator: { id: 'workspace-1' } }] },
                },
              },
            },
          ],
        },
      },
    });
    expect(JSON.stringify(applied)).not.toContain('private-membership');
  });
  it('rejects canonical Operation receivers whose Entity is not registered', () => {
    const External = entity({ name: 'UnregisteredReceiver', fields: { id: field.id() } });
    const Owner = entity({
      name: 'ReceiverOwner',
      fields: { id: field.id() },
      operations: ({ operation }) => ({
        inspect: operation({
          receiver: { kind: 'input', path: 'external' },
          input: graphSchema.object({ external: graphSchema.ref(External) }),
          run: () => Effect.succeed(undefined),
        }),
      }),
    });

    expect(() =>
      ontahi({
        storage: createInMemoryDataGraphStorage({ dataset: { ReceiverOwner: [] } }),
        entities: [Owner],
      }),
    ).toThrow(
      'Domain operation "ReceiverOwner.inspect" receiver Entity "UnregisteredReceiver" is not registered.',
    );
  });

  it('does not retain a dynamically registered Entity when receiver validation fails', () => {
    const External = entity({ name: 'DynamicExternalReceiver', fields: { id: field.id() } });
    const Owner = entity({
      name: 'DynamicReceiverOwner',
      fields: { id: field.id() },
      operations: ({ operation }) => ({
        inspect: operation({
          receiver: { kind: 'input', path: 'external' },
          input: graphSchema.object({ external: graphSchema.ref(External) }),
          run: () => Effect.succeed(undefined),
        }),
      }),
    });
    const application = ontahi({
      storage: createInMemoryDataGraphStorage({ dataset: {} }),
      entities: [],
    });

    expect(() => application.registerEntity(Owner)).toThrow(
      'receiver Entity "DynamicExternalReceiver" is not registered',
    );
    expect(application.graph.listEntities()).toEqual([]);
    expect(application.graph.getDomainOperation('DynamicReceiverOwner.inspect')).toBeUndefined();
    expect(() => application.registerEntity(Owner)).toThrow(
      'receiver Entity "DynamicExternalReceiver" is not registered',
    );
  });

  it('enforces existing stored references before an Entity mutation reaches storage', async () => {
    const Parent = entity({ name: 'ExistingParent', fields: { id: field.id() } });
    const Child = entity({
      name: 'ExistingChild',
      fields: {
        id: field.generated(field.id(), 'test-child-id'),
        parent: field.existingRef(Parent),
      },
      operations: ({ app }) => ({
        overwriteGeneratedId: app.operation.define({
          run: () =>
            getRequiredDataGraphRuntime<EntityMutationCommandExecutionRuntime<unknown>>()
              .runEntityMutationCommand({
                kind: 'entity-mutation-command',
                action: 'update',
                entityName: 'ExistingChild',
                target: {
                  kind: 'entity-ref',
                  entityName: 'ExistingChild',
                  locator: { id: 'child-1' },
                },
                values: { id: 'replacement-child' },
              })
              .pipe(Effect.orDie),
        }),
      }),
    });
    const storage = createInMemoryDataGraphStorage({
      dataset: { ExistingParent: [], ExistingChild: [] },
    });
    const application = ontahi({
      storage,
      entities: [Parent, Child],
      fieldGenerators: { 'test-child-id': () => 'child-1' },
    });
    const dispatch = (
      application as unknown as GraphCommandableOntahiApplication
    ).createGraphCommandDispatcher([
      {
        entity: Child,
        scope: 'all',
        actions: {
          create: { fields: ['parent'], result: ['id', 'parent'] },
          update: { fields: ['parent'], result: ['id', 'parent'] },
        },
      },
    ]);
    const missingParent = createEntityRef(Parent, { id: 'missing-parent' });
    const command = mutateEntity(Child).create({ parent: missingParent });

    await expect(
      dispatch(toGraphCommandRequest(command), { authority: undefined }),
    ).resolves.toMatchObject({
      kind: 'graph-command-rejection',
      diagnostic: {
        reason: 'entity_mutation_reference_not_found',
        rejection: {
          code: 'entity_mutation_reference_not_found',
          parameters: {
            entityName: 'ExistingChild',
            fieldName: 'parent',
            targetEntityName: 'ExistingParent',
          },
        },
      },
    });
    expect(storage.dataset.ExistingChild).toEqual([]);

    storage.dataset.ExistingParent = [{ id: 'parent-1' }];
    const existingParent = createEntityRef(Parent, { id: 'parent-1' });
    await expect(
      dispatch(toGraphCommandRequest(mutateEntity(Child).create({ parent: existingParent })), {
        authority: undefined,
      }),
    ).resolves.toMatchObject({ kind: 'graph-command-result' });
    expect(storage.dataset.ExistingChild).toEqual([{ id: 'child-1', parent: 'parent-1' }]);

    await expect(
      application.invokeOperation(
        application.graph.entities.ExistingChild.domain.overwriteGeneratedId,
        undefined,
      ),
    ).resolves.toMatchObject({ ok: false, kind: 'failed' });
    expect(storage.dataset.ExistingChild).toEqual([{ id: 'child-1', parent: 'parent-1' }]);

    await expect(
      dispatch(
        toGraphCommandRequest(
          mutateEntity(Child).update(Child.refById('child-1'), { parent: missingParent }),
        ),
        { authority: undefined },
      ),
    ).resolves.toMatchObject({
      kind: 'graph-command-rejection',
      diagnostic: { reason: 'entity_mutation_reference_not_found' },
    });
    expect(storage.dataset.ExistingChild).toEqual([{ id: 'child-1', parent: 'parent-1' }]);
  });

  it('registers durable Operations and resumes a persisted interaction in a new application runtime', async () => {
    const taskStorage = createInMemoryTaskStorage();
    const graphStorage = createInMemoryDataGraphStorage();
    const createApplication = () => {
      const Job = entity({
        name: 'CheckpointJob',
        fields: { id: field.id() },
        operations: ({ operation }) => ({
          review: operation({
            durable: {
              runtime: 'in-process',
              trigger: createSystemTaskTrigger({ actor: { kind: 'system' } }),
              execution: defineTaskExecution({
                initial: () => ({ step: 'approve' }),
                steps: {
                  approve: defineTaskExecutionStep({
                    run: ({ state, response }) =>
                      Effect.sync(() => {
                        getRequiredDataGraphRuntime();
                        return response && 'decision' in response
                          ? { kind: 'complete' as const, result: response.decision }
                          : {
                              kind: 'interaction' as const,
                              state,
                              interaction: {
                                id: 'approve-job',
                                prompt: 'Continue?',
                                proposal: {
                                  id: 'job-proposal',
                                  summary: 'Continue the job.',
                                  requests: [{}],
                                },
                              },
                            };
                      }),
                  }),
                },
              }),
            },
            run: () => Effect.dieMessage('Explicit execution is required.'),
          }),
        }),
      });

      return ontahi({
        storage: graphStorage,
        tasks: inProcessTasks({ storage: taskStorage }),
        entities: [Job],
      });
    };
    const firstApplication = createApplication();
    const operation = firstApplication.resolveOperation('CheckpointJob.review')!;
    const started = await firstApplication.invokeOperation(operation, {});
    expect(started).toMatchObject({ ok: true, kind: 'success' });
    if (!started.ok) throw new Error('Expected the durable Operation to start.');
    const run = started.value as { taskId: string; runId: string };

    await vi.waitFor(async () => {
      await expect(firstApplication.getTaskSnapshot(run)).resolves.toMatchObject({
        status: 'waiting',
        interaction: { id: 'approve-job', kind: 'approval' },
      });
    });

    const resumedApplication = createApplication();
    await resumedApplication.respondToTaskInteraction(
      run,
      { interactionId: 'approve-job', decision: 'approve' },
      { actor: { kind: 'system' } },
    );

    await vi.waitFor(async () => {
      await expect(resumedApplication.getTaskSnapshot(run)).resolves.toMatchObject({
        status: 'completed',
        result: 'approve',
      });
    });
  });

  it('reflects inverse related Entity rows through the bound graph runtime', async () => {
    const Tag = entity({
      name: 'ReflectedTag',
      fields: { id: field.id(), name: field.string() },
    });
    const Todo = entity({
      name: 'ReflectedTodo',
      fields: { id: field.id(), title: field.string() },
      relations: { tags: relation.manyToMany(Tag) },
    });
    const relationships: RelationshipFact[] = [];
    const storage = createInMemoryDataGraphStorage({
      dataset: {
        ReflectedTodo: [{ id: 'todo-1', title: 'Explore relations' }],
        ReflectedTag: [{ id: 'tag-1', name: 'Framework' }],
      },
      relationships,
    });
    const application = ontahi({
      storage,
      entities: [Todo, Tag],
    });
    const todo = Todo.refById('todo-1');
    const tag = Tag.refById('tag-1');
    relationships.push({
      relation: {
        sourceEntityName: 'ReflectedTodo',
        relationName: 'tags',
        targetEntityName: 'ReflectedTag',
        cardinality: 'many-to-many',
      },
      source: todo,
      target: tag,
    });

    await expect(
      application.reflectedRelatedEntityDataReader?.readRelatedEntityData({
        source: tag,
        relationName: 'ReflectedTodo.tags',
        sourceEntityName: 'ReflectedTag',
        targetEntityName: 'ReflectedTodo',
        page: 1,
        pageSize: 25,
      }),
    ).resolves.toMatchObject({
      entityName: 'ReflectedTodo',
      rows: [{ id: 'todo-1', title: 'Explore relations' }],
      totalCount: 1,
    });
    const graph = createRuntimeBoundDataGraphApi(() => storage.createRuntime());
    const Todos = graph.bindSelectionEntity(Todo);
    const Tags = graph.bindSelectionEntity(Tag);
    await expect(
      Effect.runPromise(
        Todos.relatedTo(
          Tags.selection(candidate => candidate.id.eq('tag-1')),
          {
            through: 'tags',
          },
        ).count(),
      ),
    ).resolves.toBe(1);
  });

  it('creates policy dispatchers from the application storage runtime', async () => {
    const Todo = defineEntitySchema('RemoteTodo', {
      id: field.id(),
      title: field.string(),
    });
    const application = ontahi({
      storage: createInMemoryDataGraphStorage({
        dataset: {
          RemoteTodo: [
            { id: 'todo-1', title: 'First' },
            { id: 'todo-2', title: 'Second' },
          ],
        },
      }),
      entities: { RemoteTodo: Todo },
    });
    const policy = {
      entity: Todo,
      modes: ['get', 'run', 'count'],
      cardinalities: ['one', 'many'],
      maxLimit: 50,
      fields: {
        id: { select: true },
        title: { select: true },
      },
      scope: 'all',
    } satisfies GraphReadPolicy<typeof Todo, undefined>;
    const dispatcher = application.createGraphReadDispatcher([policy]);
    const TodoSummary = Todo.view('RemoteTodoSummary', { id: true, title: true });
    const read = query(Todo).as(TodoSummary);

    await expect(
      dispatcher(toGraphReadRequest(read, 'get'), { authority: undefined }),
    ).resolves.toEqual({
      kind: 'graph-read-result',
      value: { id: 'todo-1', title: 'First' },
    });
    await expect(
      dispatcher(toGraphReadRequest(read, 'run'), { authority: undefined }),
    ).resolves.toEqual({
      kind: 'graph-read-result',
      value: [
        { id: 'todo-1', title: 'First' },
        { id: 'todo-2', title: 'Second' },
      ],
    });
    await expect(
      dispatcher(toGraphReadRequest(read, 'count'), { authority: undefined }),
    ).resolves.toEqual({ kind: 'graph-read-result', value: 2 });

    const controller = new AbortController();
    const observer = application.createGraphReadObserver([policy]);
    const observations = observer(toGraphReadRequest(read, 'run'), {
      authority: undefined,
      signal: controller.signal,
    })[Symbol.asyncIterator]();
    await expect(observations.next()).resolves.toEqual({
      done: false,
      value: {
        kind: 'graph-read-result',
        value: [
          { id: 'todo-1', title: 'First' },
          { id: 'todo-2', title: 'Second' },
        ],
      },
    });
    controller.abort();
    await expect(observations.next()).resolves.toEqual({ done: true, value: undefined });
  });

  it('invokes bound entity operations directly and promotes refs to singleton selections', async () => {
    const TodoList = entity({
      name: 'TodoList',
      fields: {
        id: field.id(),
        name: field.nonEmptyString({ trim: true }),
      },
      operations: ({ self, commands, operation }) => ({
        list: operation({
          output: self.array(),
          run: () => commands.all().orderBy(list => list.name),
        }),
        rename: operation({
          input: graphSchema.object({
            list: self.one(),
            name: field.nonEmptyString({ trim: true }),
          }),
          output: self,
          run: ({ list, name }) => list.updateReturning({ name }, ['id', 'name']),
        }),
      }),
    });
    const dataset: InMemoryDataset = {
      TodoList: [{ id: 'list-research', name: 'Research backlog' }],
    };
    const application = ontahi({
      storage: createInMemoryDataGraphStorage({ dataset }),
      entities: [TodoList],
    });

    expect(application.graph.entities.TodoList).toBe(TodoList);
    expect(TodoList.identityLocatorName).toBe('refById');
    expect(TodoList.refLocators.refById?.fields).toEqual(['id']);
    expect(application.graph.entities.TodoList.domain.list.exposure).toBe('server-only');
    expect(application.graph.entities.TodoList.domain.list.layer).toBe('TodoList');
    await expect(TodoList.list()).resolves.toMatchObject({
      ok: true,
      value: [{ id: 'list-research', name: 'Research backlog' }],
    });

    const list = TodoList.refById('list-research');
    await expect(TodoList.rename({ list, name: 'Research queue' })).resolves.toMatchObject({
      ok: true,
      value: { id: 'list-research', name: 'Research queue' },
    });
    expect(dataset.TodoList).toEqual([{ id: 'list-research', name: 'Research queue' }]);

    type RenameInput = Parameters<typeof TodoList.rename>[0];
    expectTypeOf<{ list: string; name: string }>().toMatchTypeOf<RenameInput>();
    expectTypeOf<{
      list: { id: string; name: string };
      name: string;
    }>().toMatchTypeOf<RenameInput>();
    await expect(
      TodoList.rename({ list: 'list-research', name: 'Research archive' }),
    ).resolves.toMatchObject({
      ok: true,
      value: { id: 'list-research', name: 'Research archive' },
    });
    await expect(
      TodoList.rename({
        list: { id: 'list-research', name: 'Stale browser snapshot' },
        name: 'Research library',
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: { id: 'list-research', name: 'Research library' },
    });
    expect(dataset.TodoList).toEqual([{ id: 'list-research', name: 'Research library' }]);
  });

  it('merges alternate locators into the conventional id identity', () => {
    const Profile = entity({
      name: 'Profile',
      fields: {
        id: field.id(),
        email: field.email(),
      },
      locators: {
        refByEmail: 'email',
      },
    });
    ontahi({
      storage: createInMemoryDataGraphStorage({ dataset: { Profile: [] } }),
      entities: [Profile],
    });

    expect(Profile.identityLocatorName).toBe('refById');
    expect(Profile.refLocators.refById?.fields).toEqual(['id']);
    expect(Profile.refLocators.refByEmail?.fields).toEqual(['email']);
    expect(Profile.refById('profile-1')).toMatchObject({ locator: { id: 'profile-1' } });
    expect(Profile.refByEmail('reader@example.com')).toMatchObject({
      locator: { email: 'reader@example.com' },
    });
  });

  it('hydrates semantic selection inputs before operation implementations run', async () => {
    const Todo = entity({
      name: 'Todo',
      fields: {
        id: field.id(),
        completed: field.boolean(),
      },
      locators: { refById: 'id' },
      identity: 'refById',
      domainOperationDefaults: {
        authority: 'server',
        exposure: 'server-only',
        layer: 'todos',
      },
      operations: ({ self, operation }) => ({
        complete: operation({
          input: graphSchema.object({
            todos: self.many(),
          }),
          run: ({ todos }) => todos.update({ completed: true }),
        }),
      }),
    });
    const dataset: InMemoryDataset = {
      Todo: [{ id: 'todo-1', completed: false }],
    };
    const application = ontahi({
      storage: createInMemoryDataGraphStorage({ dataset }),
      entities: [Todo],
    });

    await expect(Todo.complete({ todos: Todo.refById('todo-1') })).resolves.toMatchObject({
      ok: true,
    });
    expect(dataset.Todo).toEqual([{ id: 'todo-1', completed: true }]);

    dataset.Todo = [{ id: 'todo-1', completed: false }];
    const incompleteTodos = application.graph.entities.Todo.selection(todo =>
      todo.completed.eq(false),
    );
    await expect(Todo.complete({ todos: incompleteTodos })).resolves.toMatchObject({ ok: true });
    expect(dataset.Todo).toEqual([{ id: 'todo-1', completed: true }]);

    type CompleteInput = Parameters<typeof Todo.complete>[0];
    expectTypeOf<{ todos: string[] }>().toMatchTypeOf<CompleteInput>();
    expectTypeOf<{
      todos: Array<{ id: string; completed: boolean }>;
    }>().toMatchTypeOf<CompleteInput>();

    dataset.Todo = [{ id: 'todo-1', completed: false }];
    await expect(Todo.complete({ todos: ['todo-1'] })).resolves.toMatchObject({ ok: true });
    expect(dataset.Todo).toEqual([{ id: 'todo-1', completed: true }]);

    dataset.Todo = [{ id: 'todo-1', completed: false }];
    await expect(
      Todo.complete({ todos: [{ id: 'todo-1', completed: false }] }),
    ).resolves.toMatchObject({ ok: true });
    expect(dataset.Todo).toEqual([{ id: 'todo-1', completed: true }]);
  });

  it('projects reads directly from hydrated selection inputs', async () => {
    const Todo = entity({
      name: 'Todo',
      fields: {
        id: field.id(),
        title: field.string(),
      },
      locators: { refById: 'id' },
      identity: 'refById',
      operations: ({ self, operation }) => ({
        list: operation({
          input: self.many(),
          output: self.array(),
          run: todos => todos.orderBy(todo => todo.title).run(),
        }),
      }),
    });
    ontahi({
      storage: createInMemoryDataGraphStorage({
        dataset: {
          Todo: [
            { id: 'todo-b', title: 'Write examples' },
            { id: 'todo-a', title: 'Design fluent selections' },
          ],
        },
      }),
      entities: [Todo],
    });

    await expect(
      Todo.list(Todo.selection(todo => todo.id.in(['todo-a', 'todo-b']))),
    ).resolves.toMatchObject({
      ok: true,
      value: [
        { id: 'todo-a', title: 'Design fluent selections' },
        { id: 'todo-b', title: 'Write examples' },
      ],
    });
  });

  it('projects a Selection-shaped Operation result through one final Query', async () => {
    const Company = entity({
      name: 'Company',
      fields: { id: field.id(), name: field.string() },
    });
    const Owner = entity({
      name: 'Owner',
      fields: { id: field.id(), name: field.string(), company: field.ref(Company) },
    });
    const Truck = entity({
      name: 'Truck',
      fields: {
        id: field.id(),
        brand: field.string(),
        owner: field.nullable(field.ref(Owner)),
      },
    });
    const Driver = entity({
      name: 'Driver',
      fields: { id: field.id(), name: field.string() },
    });
    const Country = entity({
      name: 'Country',
      fields: { id: field.id(), code: field.string() },
    });
    const Place = entity({
      name: 'Place',
      fields: { id: field.id(), name: field.string(), country: field.ref(Country) },
    });
    const Stop = entity({
      name: 'Stop',
      fields: {
        id: field.id(),
        tripId: field.string(),
        order: field.integer(),
        place: field.ref(Place),
      },
    });
    const Trip = entity({
      name: 'Trip',
      fields: {
        id: field.id(),
        region: field.string(),
        status: field.string(),
        truck: field.ref(Truck),
        driver: field.nullable(field.ref(Driver)),
      },
      relations: { stops: relation.hasMany(Stop, { via: 'tripId' }) },
      operations: ({ self, commands, operation }) => ({
        available: operation({
          input: graphSchema.object({ trips: self.many() }),
          output: self.many(),
          run: ({ trips }) => trips.and(trip => trip.status.eq('available')),
        }),
        firstAvailable: operation({
          input: graphSchema.object({ trips: self.many() }),
          output: self.one(),
          run: ({ trips }) => trips.and(trip => trip.status.eq('available')),
        }),
        materializedTooEarly: operation({
          output: self.many(),
          run: () => commands.all().run() as never,
        }),
        implicitSelection: operation({
          run: () => commands.all(),
        }),
      }),
    });
    const TripList = Trip.view('TripList', {
      id: true,
      region: true,
      driver: true,
      truck: {
        brand: true,
        owner: { name: true, company: { name: true } },
      },
      stops: {
        order: true,
        place: { name: true, country: { code: true } },
      },
    });
    const baseStorage = createInMemoryDataGraphStorage({
      dataset: {
        Company: [{ id: 'company-1', name: 'Acme' }],
        Owner: [{ id: 'owner-1', name: 'Ada', company: 'company-1' }],
        Truck: [{ id: 'truck-1', brand: 'Volvo', owner: 'owner-1' }],
        Driver: [{ id: 'driver-1', name: 'Grace' }],
        Country: [{ id: 'country-1', code: 'AR' }],
        Place: [{ id: 'place-1', name: 'Rosario', country: 'country-1' }],
        Stop: [{ id: 'stop-1', tripId: 'trip-1', order: 1, place: 'place-1' }],
        Trip: [
          {
            id: 'trip-1',
            region: 'south',
            status: 'available',
            truck: 'truck-1',
            driver: 'driver-1',
          },
          {
            id: 'trip-2',
            region: 'south',
            status: 'assigned',
            truck: 'truck-1',
            driver: null,
          },
        ],
      },
    });
    const runtime = baseStorage.createRuntime();
    const runSpy = vi.spyOn(runtime, 'run');
    const getSpy = vi.spyOn(runtime, 'get');
    const storage = {
      ...baseStorage,
      createRuntime: () => runtime,
    };
    const application = ontahi({
      storage,
      entities: [Company, Owner, Truck, Driver, Country, Place, Stop, Trip],
    });

    const candidateTrips = Trip.selection(trip => trip.region.eq('south'));
    const call = Trip.available({ trips: candidateTrips }).as(TripList);

    const finalQuery = call.inspect();
    expect(finalQuery).toMatchObject({
      kind: 'query',
      root: { name: 'Trip' },
      select: {
        id: { kind: 'field-ref', fieldName: 'id' },
        region: { kind: 'field-ref', fieldName: 'region' },
        driver: { kind: 'field-ref', fieldName: 'driver' },
      },
      selection: { kind: 'and' },
    });
    expect(compileQueryPlan(finalQuery, undefined).includes).toMatchObject([
      {
        relationName: 'truck',
        targetEntity: 'Truck',
        includes: [
          {
            relationName: 'owner',
            targetEntity: 'Owner',
            includes: [{ relationName: 'company', targetEntity: 'Company', includes: [] }],
          },
        ],
      },
      {
        relationName: 'stops',
        targetEntity: 'Stop',
        includes: [
          {
            relationName: 'place',
            targetEntity: 'Place',
            includes: [{ relationName: 'country', targetEntity: 'Country', includes: [] }],
          },
        ],
      },
    ]);
    expect(runSpy).not.toHaveBeenCalled();
    expect(getSpy).not.toHaveBeenCalled();
    expect(() => Trip.materializedTooEarly().as(TripList).inspect()).toThrow(
      'Projectable operation "Trip.materializedTooEarly" must return a declarative Selection before materialization.',
    );
    const DriverView = Driver.view('DriverView', { name: true });
    expect(() => Trip.available({ trips: candidateTrips }).as(DriverView as never)).toThrow(
      'Cannot project Trip.available (Trip) as DriverView (Driver).',
    );

    await expect(call.run()).resolves.toMatchObject({
      ok: true,
      value: [
        {
          id: 'trip-1',
          region: 'south',
          driver: { kind: 'entity-ref', entityName: 'Driver' },
          truck: { brand: 'Volvo', owner: { name: 'Ada', company: { name: 'Acme' } } },
          stops: [{ order: 1, place: { name: 'Rosario', country: { code: 'AR' } } }],
        },
      ],
    });
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).not.toHaveBeenCalled();

    runSpy.mockClear();
    const dispatcher = createOperationInvocationDispatcher(application);
    await expect(
      dispatcher({
        kind: 'invoke',
        operationId: 'Trip.available',
        input: { trips: candidateTrips.toJSON() },
        view: TripList.toJSON(),
      }),
    ).resolves.toMatchObject({
      kind: 'invocation-result',
      result: {
        ok: true,
        value: [
          {
            id: 'trip-1',
            truck: { owner: { company: { name: 'Acme' } } },
            stops: [{ place: { country: { code: 'AR' } } }],
          },
        ],
      },
    });
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).not.toHaveBeenCalled();

    await expect(
      Trip.firstAvailable({ trips: candidateTrips }).as(TripList).run(),
    ).resolves.toMatchObject({
      ok: true,
      value: {
        id: 'trip-1',
        region: 'south',
        truck: { brand: 'Volvo' },
      },
    });
    expect(runSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledTimes(1);

    const eager = Trip.implicitSelection();
    expectTypeOf(eager).toMatchTypeOf<Promise<unknown>>();
    expect(eager).toBeInstanceOf(Promise);
    expect('as' in eager).toBe(false);
    await expect(eager).resolves.toMatchObject({ ok: true });
  });

  it('binds opaque operation groups without exposing their implementation type', async () => {
    const defineNoteOperations = ({ app, self }: OntahiOperationGroupContext) => ({
      inspect: app.operation.define({
        output: self.array(),
        run: () => Effect.succeed([]),
      }),
    });
    const NoteOperations = operationGroup(['inspect'] as const, defineNoteOperations);
    const Note = entity({
      name: 'Note',
      fields: { id: field.id() },
      domainOperationDefaults: {
        authority: 'server',
        exposure: 'server-only',
        layer: 'notes',
      },
      operations: context => NoteOperations(context),
    });
    const application = ontahi({
      storage: createInMemoryDataGraphStorage({ dataset: { Note: [] } }),
      entities: [Note],
    });

    expect(application.graph.entities.Note.domain.inspect.id).toBe('Note.inspect');
    await expect(
      application.invokeOperation(application.graph.entities.Note.domain.inspect, undefined),
    ).resolves.toMatchObject({ ok: true, value: [] });
  });

  it('rejects an operation group whose public names drift from its factory', () => {
    const NoteOperations = operationGroup(['inspect', 'archive'] as const, () => ({
      inspect: { kind: 'domain-operation' },
    }));

    expect(() =>
      NoteOperations({ app: {} as OntahiApplicationBuilder, self: {} as never }),
    ).toThrow('missing: archive');
  });

  it('binds storage, entities, operations, runtime, and reflection in one declaration', async () => {
    const Note = entity({
      name: 'Note',
      fields: {
        id: field.id(),
        title: field.string(),
        version: field.string(),
      },
      display: {
        primary: 'title',
        search: ['title'],
      },
      freshness: {
        version: 'version',
      },
      locators: { byId: 'id' },
      identity: 'byId',
      values: {
        list: valueRef(),
        byId: valueRef((id: string) => [id]),
      },
      domainOperationDefaults: {
        authority: 'server',
        exposure: 'bridge',
        layer: 'notes',
      },
      operations: ({ self, commands, operation }) => ({
        list: operation({
          output: self.array(),
          run: () => commands.all(),
        }),
      }),
    });
    const dataset: InMemoryDataset = {
      Note: [{ id: 'note-1', title: 'One root', version: 'v1' }],
    };
    const storage = createInMemoryDataGraphStorage({ dataset });
    const bindEntities = vi.spyOn(storage, 'bindEntities');
    const application = ontahi({
      storage,
      entities: [Note],
    });

    expect(bindEntities).toHaveBeenCalledWith([Note]);
    expect(Note.identityLocatorName).toBe('byId');
    expect(Note.refLocators.refById?.fields).toEqual(['id']);
    expect(Note.refLocators.byId?.fields).toEqual(['id']);
    const operation = application.graph.getDomainOperation('Note.list');
    expect(operation).toBeDefined();
    expect(application.graph.getEntity('Note')?.entityName).toBe('Note');
    expect(application.graph.getEntity('Note')?.displayMetadata).toEqual({
      primary: 'title',
      search: ['title'],
    });
    expect(application.graph.getEntity('Note')?.freshnessMetadata).toEqual({
      version: 'version',
    });
    expect(application.graph.entities.Note.values.list()).toEqual({
      entity: 'Note',
      kind: 'list',
    });
    expect(application.graph.entities.Note.values.byId('note-1')).toEqual({
      entity: 'Note',
      kind: 'byId',
      id: ['note-1'],
    });
    expect(application.registerBoundEntities({ Note })).toBe(application.graph);
    expect(application.graph.entities.Note).toBe(Note);
    expect(application.storage.kind).toBe('in-memory');
    expect(application.storage.dataset).toBe(dataset);
    await expect(application.invokeOperation(operation!, undefined)).resolves.toMatchObject({
      ok: true,
      kind: 'success',
      value: [{ id: 'note-1', title: 'One root', version: 'v1' }],
    });
    await expect(
      application.reflectedEntityDataReader?.readEntityData({ entityName: 'Note' }),
    ).resolves.toMatchObject({
      rows: [{ id: 'note-1', title: 'One root', version: 'v1' }],
    });
  });

  it('selects an Operation implementation from the application environment and explains it', async () => {
    let selectedAttemptImplementation: unknown;
    const Analysis = entity({
      name: 'BoundAnalysis',
      fields: { id: field.id() },
      operations: ({ app }) => ({
        summarize: app.operation.define({
          implementations: {
            local: {
              kind: 'code',
              run: () => Effect.succeed({ summary: 'local' }),
            },
            model: {
              kind: 'model',
              run: () =>
                Effect.sync(() => {
                  selectedAttemptImplementation =
                    getCurrentOperationExecutionAttempt()?.implementation;
                  return { summary: 'model' };
                }),
            },
          },
          dispatch: operationBinding('analysis'),
        }),
      }),
    });
    const application = ontahi({
      storage: createInMemoryDataGraphStorage({ dataset: { BoundAnalysis: [] } }),
      entities: [Analysis],
      operationBindings: { analysis: 'model' },
    });
    const operation = application.graph.getDomainOperation('BoundAnalysis.summarize')!;

    await expect(application.invokeOperation(operation, {})).resolves.toMatchObject({
      ok: true,
      value: { summary: 'model' },
    });
    expect(operation.implementation).toEqual({
      selected: 'model',
      kind: 'model',
      selection: { kind: 'environment-binding', binding: 'analysis' },
    });
    expect(selectedAttemptImplementation).toEqual({ id: 'model', kind: 'model' });
    expect(
      application.graph.describe().domainOperations.find(({ id }) => id === operation.id),
    ).toMatchObject({ implementation: operation.implementation });
  });

  it('rejects missing and unknown environment Operation implementation bindings', () => {
    const Analysis = entity({
      name: 'InvalidBoundAnalysis',
      fields: { id: field.id() },
      operations: ({ app }) => ({
        summarize: app.operation.define({
          implementations: {
            local: { run: () => Effect.succeed({ summary: 'local' }) },
          },
          dispatch: operationBinding('analysis'),
        }),
      }),
    });
    const storage = () => createInMemoryDataGraphStorage({ dataset: { InvalidBoundAnalysis: [] } });

    expect(() => ontahi({ storage: storage(), entities: [Analysis] })).toThrow(
      'requires environment implementation binding "analysis"',
    );
    expect(() =>
      ontahi({
        storage: storage(),
        entities: [Analysis],
        operationBindings: { analysis: 'missing' },
      }),
    ).toThrow('selects unknown implementation "missing"');
  });

  it('supports empty implementation names in static and environment dispatch', async () => {
    const Analysis = entity({
      name: 'EmptyNamedImplementationAnalysis',
      fields: { id: field.id() },
      operations: ({ app }) => ({
        staticallySelected: app.operation.define({
          implementations: { '': { run: () => Effect.succeed('static') } },
          dispatch: { use: '' },
        }),
        environmentSelected: app.operation.define({
          implementations: { '': { run: () => Effect.succeed('environment') } },
          dispatch: operationBinding('analysis'),
        }),
      }),
    });
    const application = ontahi({
      storage: createInMemoryDataGraphStorage(),
      entities: [Analysis],
      operationBindings: { analysis: '' },
    });

    await expect(
      application.invokeOperation(
        application.graph.getDomainOperation(
          'EmptyNamedImplementationAnalysis.staticallySelected',
        )!,
        {},
      ),
    ).resolves.toMatchObject({
      ok: true,
      value: 'static',
    });
    await expect(
      application.invokeOperation(
        application.graph.getDomainOperation(
          'EmptyNamedImplementationAnalysis.environmentSelected',
        )!,
        {},
      ),
    ).resolves.toMatchObject({
      ok: true,
      value: 'environment',
    });
  });

  it('does not resolve environment bindings through inherited object properties', () => {
    const Analysis = entity({
      name: 'OwnBindingAnalysis',
      fields: { id: field.id() },
      operations: ({ app }) => ({
        summarize: app.operation.define({
          implementations: { local: { run: () => Effect.succeed('local') } },
          dispatch: operationBinding('constructor'),
        }),
      }),
    });
    const storage = () => createInMemoryDataGraphStorage();

    expect(() => ontahi({ storage: storage(), entities: [Analysis] })).toThrow(
      'requires environment implementation binding "constructor"',
    );
    expect(() =>
      ontahi({
        storage: storage(),
        entities: [Analysis],
        operationBindings: { constructor: 'constructor' },
      }),
    ).toThrow('selects unknown implementation "constructor"');
  });

  it('does not expose caller-authored effective implementation metadata', () => {
    const Analysis = entity({
      name: 'AuthoredImplementationMetadataAnalysis',
      fields: { id: field.id() },
      operations: ({ app }) => {
        const authored = {
          run: () => Effect.succeed('summary'),
          implementation: {
            selected: 'invented',
            selection: { kind: 'static' as const },
          },
        };
        return { summarize: app.operation.define(authored) };
      },
    });
    const application = ontahi({ storage: createInMemoryDataGraphStorage(), entities: [Analysis] });
    const operation = application.graph.getDomainOperation(
      'AuthoredImplementationMetadataAnalysis.summarize',
    )!;

    expect(operation.implementation).toBeUndefined();
    expect(
      application.graph.describe().domainOperations.find(({ id }) => id === operation.id),
    ).not.toHaveProperty('implementation');
  });

  it('injects typed sibling entities and application capabilities into unified operations', () => {
    const Label = entity({
      name: 'Label',
      fields: {
        id: field.id(),
        name: field.string(),
      },
    });
    const requiresTenant = () => ({ kind: 'requirement' as const });
    const Book = entity({
      name: 'Book',
      fields: {
        id: field.id(),
        title: field.string(),
      },
      uses: {
        capabilities: {
          require: { requiresTenant },
        },
        entities: { Label },
      },
      domainOperationDefaults: {
        authority: 'server',
        exposure: 'server-only',
        layer: 'books',
      },
      operations: ({ app, entities }) => ({
        inspectDependencies: app.operation.define({
          run: () => {
            expect(typeof entities.Label.upsertMany).toBe('function');
            return Effect.succeed({
              requirement: app.require.requiresTenant(),
              labelEntity: entities.Label.entityName,
            });
          },
        }),
      }),
    });
    const application = ontahi({
      storage: createInMemoryDataGraphStorage({ dataset: { Book: [], Label: [] } }),
      capabilities: {
        require: { requiresTenant },
      },
      entities: [Book, Label],
    });

    return expect(
      application.invokeOperation(
        application.graph.entities.Book.domain.inspectDependencies,
        undefined,
      ),
    ).resolves.toMatchObject({
      ok: true,
      value: {
        requirement: { kind: 'requirement' },
        labelEntity: 'Label',
      },
    });
  });

  it('classifies graph and domain operations from one unified declaration', () => {
    const Note = entity({
      name: 'Note',
      fields: {
        id: field.id(),
      },
      exposure: 'browser-direct',
      domainOperationDefaults: {
        authority: 'server',
        exposure: 'bridge',
        layer: 'notes',
      },
      operations: ({ app, commands }) => ({
        save: defineGraphOperation({
          authority: 'client-safe',
          exposure: 'browser-direct',
          run: (input: { id: string }) =>
            commands.upsert(input, {
              conflictOn: ['id'],
              strategy: 'merge',
            }),
        }),
        inspect: app.operation.define({
          run: () => Effect.succeed('ok'),
        }),
      }),
    });
    const application = ontahi({
      storage: createInMemoryDataGraphStorage({ dataset: { Note: [] } }),
      entities: [Note],
    });

    expect(application.graph.entities.Note.graph.exposure).toBe('browser-direct');
    expect(application.graph.entities.Note.operations.save.id).toBe('Note.save');
    expect(application.graph.entities.Note.domain.inspect.id).toBe('Note.inspect');
  });

  it('prepares lazy entity relations before binding the application graph', () => {
    const Book = entity({
      name: 'Book',
      fields: {
        id: field.id(),
        title: field.string(),
      },
    });
    let relationsEvaluated = false;
    let operationSawPreparedRelation = false;
    let storageSawPreparedRelation = false;
    const BookLabel = entity({
      name: 'BookLabel',
      fields: {
        id: field.id(),
        bookId: field.id(),
      },
      relations: () => {
        relationsEvaluated = true;
        return {
          book: relation.belongsTo(Book),
        };
      },
      operations: ({ self }) => {
        operationSawPreparedRelation = self.relations.book?.target === Book;
        return {};
      },
    });

    expect(relationsEvaluated).toBe(false);

    const storage = createInMemoryDataGraphStorage({ dataset: {} });
    const application = ontahi({
      storage: {
        ...storage,
        bindEntities: entities => {
          const boundBookLabel = entities.find(entity => entity.name === 'BookLabel');
          storageSawPreparedRelation = boundBookLabel?.relations.book?.target === Book;
          storage.bindEntities?.(entities);
        },
      },
      entities: [Book, BookLabel],
    });

    expect(relationsEvaluated).toBe(true);
    expect(storageSawPreparedRelation).toBe(true);
    expect(operationSawPreparedRelation).toBe(true);
    expect(BookLabel.relations.book).toMatchObject({
      kind: 'relation',
      relationKind: 'belongsTo',
      target: Book,
    });
    expect(application.graph.getEntity('BookLabel')?.relations.book?.target).toBe(Book);
  });

  it('resolves recursive semantic entity references independently of registration order', () => {
    const FolderEntryFields = {
      id: field.id(),
      folderId: field.id(),
    };
    const Folder = entity({
      name: 'Folder',
      fields: {
        id: field.id(),
      },
      relations: {
        entries: relation.hasMany(entity.ref('FolderEntry'), { via: 'folderId' }),
      },
      uses: {
        entities: {
          FolderEntry: entity.ref('FolderEntry'),
        },
      },
      operations: ({ commandsFor, entities }) => {
        expect(entities.FolderEntry.entityName).toBe('FolderEntry');
        commandsFor(entity.ref('FolderEntry', { fields: FolderEntryFields })).where(entry =>
          entry.folderId.eq('folder-1'),
        );
        return {};
      },
    });
    const FolderEntry = entity({
      name: 'FolderEntry',
      fields: FolderEntryFields,
      relations: {
        folder: relation.belongsTo(entity.ref('Folder'), { via: 'folderId' }),
      },
    });

    const application = ontahi({
      storage: createInMemoryDataGraphStorage({ dataset: { Folder: [], FolderEntry: [] } }),
      entities: [FolderEntry, Folder],
    });

    expect((Folder.relations as Record<string, any>).entries.target).toBe(FolderEntry);
    expect((FolderEntry.relations as Record<string, any>).folder.target).toBe(Folder);
    expect((application.graph.getEntity('Folder') as any)?.relations.entries.target).toBe(
      FolderEntry,
    );
  });

  it('materializes ordered semantic has-many only over a required inverse Reference Field', () => {
    const List = entity({
      name: 'SemanticOrderedList',
      fields: { id: field.id() },
      relations: () => ({
        items: relation.hasMany(entity.ref('SemanticOrderedItem'), {
          via: 'list',
          ordered: true,
        }),
      }),
    });
    const Item = entity({
      name: 'SemanticOrderedItem',
      fields: { id: field.id(), list: field.ref(List) },
    });

    ontahi({
      storage: createInMemoryDataGraphStorage({
        dataset: { SemanticOrderedList: [], SemanticOrderedItem: [] },
      }),
      entities: [List, Item],
    });

    expect((List.relations as Record<string, any>).items).toMatchObject({
      relationKind: 'hasMany',
      ordered: true,
      targetField: 'list',
      target: Item,
    });

    const InvalidList = entity({
      name: 'InvalidSemanticOrderedList',
      fields: { id: field.id() },
      relations: () => ({
        items: relation.hasMany(entity.ref('InvalidSemanticOrderedItem'), {
          via: 'list',
          ordered: true,
        }),
      }),
    });
    const InvalidItem = entity({
      name: 'InvalidSemanticOrderedItem',
      fields: { id: field.id(), list: field.nullable(field.ref(InvalidList)) },
    });
    expect(() =>
      ontahi({
        storage: createInMemoryDataGraphStorage({
          dataset: { InvalidSemanticOrderedList: [], InvalidSemanticOrderedItem: [] },
        }),
        entities: [InvalidList, InvalidItem],
      }),
    ).toThrow(
      'Ordered Relation InvalidSemanticOrderedList.items requires a direct hasMany via a required Reference Field',
    );

    const LookalikeList = defineEntitySchema('IdentitySemanticOrderedList', { id: field.id() });
    const IdentityList = entity({
      name: 'IdentitySemanticOrderedList',
      fields: { id: field.id() },
      relations: () => ({
        items: relation.hasMany(entity.ref('IdentitySemanticOrderedItem'), {
          via: 'list',
          ordered: true,
        }),
      }),
    });
    const IdentityItem = entity({
      name: 'IdentitySemanticOrderedItem',
      fields: { id: field.id(), list: field.ref(LookalikeList) },
    });
    expect(() =>
      ontahi({
        storage: createInMemoryDataGraphStorage({
          dataset: { IdentitySemanticOrderedList: [], IdentitySemanticOrderedItem: [] },
        }),
        entities: [IdentityList, IdentityItem],
      }),
    ).toThrow(
      'Ordered Relation IdentitySemanticOrderedList.items requires a direct hasMany via a required Reference Field',
    );
  });

  it('scopes reusable semantic refs to each application entity registry', () => {
    const TargetFields = { id: field.id() };
    const TargetRef = entity.ref('Target', { fields: TargetFields });
    const TargetA = entity({
      name: 'Target',
      fields: TargetFields,
    });
    const SourceA = entity({
      name: 'SourceA',
      fields: { id: field.id(), targetId: field.id() },
      relations: {
        target: relation.belongsTo(TargetRef, { via: 'targetId' }),
      },
    });
    ontahi({
      storage: createInMemoryDataGraphStorage({ dataset: { SourceA: [], Target: [] } }),
      entities: [SourceA, TargetA],
    });

    const TargetB = entity({
      name: 'Target',
      fields: TargetFields,
    });
    const SourceB = entity({
      name: 'SourceB',
      fields: { id: field.id(), targetId: field.id() },
      relations: {
        target: relation.belongsTo(TargetRef, { via: 'targetId' }),
      },
    });
    ontahi({
      storage: createInMemoryDataGraphStorage({ dataset: { SourceB: [], Target: [] } }),
      entities: [SourceB, TargetB],
    });

    expect(SourceA.relations.target.target).toBe(TargetA);
    expect(SourceB.relations.target.target).toBe(TargetB);
  });

  it('validates a reused declaration against every application entity registry', () => {
    const Target = entity({
      name: 'Target',
      fields: { id: field.id() },
    });
    const Source = entity({
      name: 'Source',
      fields: { id: field.id(), targetId: field.id() },
      relations: {
        target: relation.belongsTo(entity.ref('Target'), { via: 'targetId' }),
      },
    });
    ontahi({
      storage: createInMemoryDataGraphStorage({ dataset: { Source: [], Target: [] } }),
      entities: [Source, Target],
    });

    expect(() =>
      ontahi({
        storage: createInMemoryDataGraphStorage({ dataset: { Source: [] } }),
        entities: [Source],
      }),
    ).toThrow('Entity reference Target is not registered.');
  });

  it('rejects semantic entity references to entities outside the application', () => {
    const Note = entity({
      name: 'Note',
      fields: { id: field.id(), externalId: field.id() },
      relations: {
        external: relation.belongsTo(entity.ref('External'), { via: 'externalId' }),
      },
    });

    expect(() =>
      ontahi({
        storage: createInMemoryDataGraphStorage({ dataset: { Note: [] } }),
        entities: [Note],
      }),
    ).toThrow('Entity reference External is not registered.');
  });

  it('declares a has-many relation through the target foreign-key field', () => {
    const BookLabel = entity({
      name: 'BookLabel',
      fields: {
        id: field.id(),
        bookId: field.id(),
      },
    });
    const Book = entity({
      name: 'Book',
      fields: {
        id: field.id(),
      },
      relations: {
        labels: relation.hasMany(BookLabel, {
          via: 'bookId',
          constraints: [
            relationConstraint.target(BookLabel, label => label.id.eq('visible'), {
              code: 'label_hidden',
              message: 'Label is hidden.',
            }),
          ],
        }),
      },
    });

    expect(Book.relations.labels).toMatchObject({
      relationKind: 'hasMany',
      target: BookLabel,
      targetField: 'bookId',
      constraints: [
        expect.objectContaining({
          kind: 'participant-selection',
          rejection: expect.objectContaining({ code: 'label_hidden' }),
        }),
      ],
    });
  });

  it('derives an inverse relation from a target reference field', () => {
    const TodoFields = {
      id: field.id(),
      title: field.string(),
    };
    const TodoRef = entity.ref('Todo', { fields: TodoFields });
    const Todo = entity({
      name: 'Todo',
      fields: TodoFields,
      relations: () => ({
        tagAssignments: relation.inverse(TodoTag.fields.todo),
      }),
    });
    const Tag = entity({
      name: 'Tag',
      fields: { id: field.id(), name: field.string() },
    });
    const TodoTag = entity({
      name: 'TodoTag',
      fields: {
        todo: field.ref(TodoRef),
        tag: field.ref(Tag),
      },
    });

    ontahi({
      storage: createInMemoryDataGraphStorage({ dataset: { Todo: [], Tag: [], TodoTag: [] } }),
      entities: [Todo, Tag, TodoTag],
    });

    expect(TodoTag.relations.todo).toMatchObject({
      relationKind: 'belongsTo',
      target: Todo,
      sourceField: 'todo',
    });
    expect(Todo.relations.tagAssignments).toMatchObject({
      relationKind: 'hasMany',
      target: TodoTag,
      targetField: 'todo',
    });
  });

  it('declares an attribute-free many-to-many Relation without a join Entity', () => {
    const Tag = entity({
      name: 'Tag',
      fields: { id: field.id(), name: field.string() },
    });
    const Todo = entity({
      name: 'Todo',
      fields: { id: field.id(), title: field.string() },
      relations: { tags: relation.manyToMany(Tag) },
    });

    ontahi({
      storage: createInMemoryDataGraphStorage({ dataset: { Todo: [], Tag: [] } }),
      entities: [Todo, Tag],
    });

    expect(Todo.relations.tags).toMatchObject({
      relationKind: 'manyToMany',
      target: Tag,
    });
  });

  it('materializes lazy many-to-many constraint authoring as portable Relation metadata', () => {
    const Tag = entity({
      name: 'ConstrainedTag',
      fields: { id: field.id() },
    });
    let constraintsEvaluated = false;
    const Todo = entity({
      name: 'ConstrainedTodo',
      fields: { id: field.id(), completed: field.boolean() },
      relations: {
        tags: relation.manyToMany(Tag, {
          constraints: () => {
            constraintsEvaluated = true;
            return [
              relationConstraint.target(Tag, tag => tag.id.eq('assignable'), {
                code: 'tag_not_assignable',
                message: 'This tag cannot be assigned.',
              }),
            ];
          },
        }),
      },
      uses: { entities: () => ({ Tag }) },
    });

    expect(constraintsEvaluated).toBe(false);
    ontahi({
      storage: createInMemoryDataGraphStorage({
        dataset: { ConstrainedTodo: [], ConstrainedTag: [] },
      }),
      entities: [Todo, Tag],
    });

    expect(constraintsEvaluated).toBe(true);
    expect(Todo.relations.tags?.constraints).toEqual([
      expect.objectContaining({
        kind: 'participant-selection',
        participant: 'target',
        rejection: expect.objectContaining({ code: 'tag_not_assignable' }),
      }),
    ]);
    expect(typeof Todo.relations.tags?.constraints).not.toBe('function');
  });

  it('preserves explicit relation mappings when composing the application', () => {
    const Book = entity({
      name: 'Book',
      fields: {
        id: field.id(),
      },
    });
    const BookLabel = entity({
      name: 'BookLabel',
      fields: {
        id: field.id(),
        bookId: field.id(),
      },
      relations: {
        book: relation.belongsTo(Book),
      },
    });

    expect(
      mapRelation(BookLabel, 'book', {
        type: 'many-to-one',
        from: 'book_labels.book_id',
        to: 'books.id',
      }),
    ).toMatchObject({
      mapping: {
        type: 'many-to-one',
        fromTable: 'book_labels',
        fromColumn: 'book_id',
        toTable: 'books',
        toColumn: 'id',
      },
    });
    const mapping = BookLabel.relations.book?.mapping;
    ontahi({
      storage: createInMemoryDataGraphStorage(),
      entities: [Book, BookLabel],
    });
    expect(BookLabel.relations.book?.mapping).toBe(mapping);
  });

  it('composes unified declarations with deferred migration modules', () => {
    const Note = entity({
      name: 'Note',
      fields: {
        id: field.id(),
      },
    });
    const LegacyLabelSchema = defineEntitySchema('LegacyLabel', {
      id: field.id(),
    });
    const LegacyLabel = entityModule({
      entity: LegacyLabelSchema,
      bind: app => app.graph.defineEntity(LegacyLabelSchema),
    });

    const application = ontahi({
      storage: createInMemoryDataGraphStorage(),
      entities: [Note],
    });

    expect(application.graph.entityNames).toEqual(['Note']);
    const boundLegacyLabel = application.registerEntity(LegacyLabel);

    expect(application.graph.entityNames).toEqual(['Note', 'LegacyLabel']);
    expect(application.graph.listEntities()).toContain(boundLegacyLabel);
  });

  it('pre-binds every semantic entity for deferred module dependencies', () => {
    const NoteSchema = defineEntitySchema('CatalogNote', {
      id: field.id(),
      labelId: field.id(),
    });
    const Label = entity({
      name: 'CatalogLabel',
      fields: {
        id: field.id(),
      },
    });
    const Note = entityModule({
      entity: NoteSchema,
      bind: (app, { entities }) => {
        expect(entities.CatalogLabel).toBeDefined();
        return app.graph.defineEntity(NoteSchema, {
          domainOperationDefaults: {
            authority: 'server',
            exposure: 'server-only',
          },
          domainOperations: {
            labels: app.operation.define({
              run: () => entities.CatalogLabel.all(),
            }),
          },
        });
      },
    });

    const application = ontahi({
      storage: createInMemoryDataGraphStorage(),
      entities: [Note, Label],
    });

    expect(application.graph.entityNames).toEqual(['CatalogNote', 'CatalogLabel']);
  });

  it('resolves environment Operation bindings declared by custom entity modules', async () => {
    const AnalysisSchema = defineEntitySchema('CustomBoundAnalysis', { id: field.id() });
    const Analysis = entityModule({
      entity: AnalysisSchema,
      bind: app =>
        app.graph.defineEntity(AnalysisSchema, {
          domainOperations: {
            summarize: app.operation.define({
              implementations: {
                local: { run: () => Effect.succeed('local') },
                model: { run: () => Effect.succeed('model') },
              },
              dispatch: operationBinding('analysis'),
            }),
          },
        }),
    });
    expect(() =>
      ontahi({ storage: createInMemoryDataGraphStorage(), entities: [Analysis] }),
    ).toThrow('requires environment implementation binding "analysis"');
    const application = ontahi({
      storage: createInMemoryDataGraphStorage(),
      entities: [Analysis],
      operationBindings: { analysis: 'model' },
    });
    const operation = application.graph.getDomainOperation('CustomBoundAnalysis.summarize')!;

    await expect(application.invokeOperation(operation, {})).resolves.toMatchObject({
      ok: true,
      value: 'model',
    });
    expect(operation.implementation).toMatchObject({
      selected: 'model',
      selection: { kind: 'environment-binding', binding: 'analysis' },
    });
  });

  it('can replace the binder of a unified declaration without losing its preparation', () => {
    const Note = entity({
      name: 'Note',
      fields: {
        id: field.id(),
      },
    });
    const NoteComment = entity({
      name: 'NoteComment',
      fields: {
        id: field.id(),
        noteId: field.id(),
      },
      relations: () => ({
        note: relation.belongsTo(Note),
      }),
    });
    let customBinderCalled = false;
    const WrappedNoteComment = entityModule({
      entity: NoteComment,
      bind: app => {
        customBinderCalled = true;
        return app.graph.defineEntity(NoteComment);
      },
    });

    const application = ontahi({
      storage: createInMemoryDataGraphStorage(),
      entities: [Note, WrappedNoteComment],
    });

    expect(NoteComment.relations.note?.target).toBe(Note);
    expect(customBinderCalled).toBe(true);
    expect(application.graph.getEntity('NoteComment')).toBeDefined();
  });

  it('exposes typed application capabilities during deferred binding', () => {
    type TestCapabilities = {
      auth: {
        currentUserId: () => string;
      };
    };
    const LegacyNoteSchema = defineEntitySchema('LegacyNote', {
      id: field.id(),
    });
    let boundUserId: string | undefined;
    const LegacyNote = entityModule({
      entity: LegacyNoteSchema,
      bind: (app: OntahiApplicationBuilder<TestCapabilities>) => {
        boundUserId = app.auth.currentUserId();
        return app.graph.defineEntity(LegacyNoteSchema);
      },
    });

    const application = ontahi({
      storage: createInMemoryDataGraphStorage(),
      capabilities: {
        auth: {
          currentUserId: () => 'user-1',
        },
      },
      entities: [LegacyNote],
    });

    expect(boundUserId).toBe('user-1');
    expect(application.app.auth.currentUserId()).toBe('user-1');
  });

  it('lets a deferred binder select only the application capabilities it consumes', () => {
    type TestCapabilities = {
      auth: {
        currentUserId: () => string;
      };
    };
    const LegacyNoteSchema = defineEntitySchema('CapabilityBoundNote', {
      id: field.id(),
    });
    let boundUserId: string | undefined;
    const LegacyNote = entityModuleWithCapabilities({
      entity: LegacyNoteSchema,
      capabilities: (app: OntahiApplicationBuilder<TestCapabilities>) => ({
        currentUserId: app.auth.currentUserId,
      }),
      bind: (app, capabilities) => {
        boundUserId = capabilities.currentUserId();
        return app.graph.defineEntity(LegacyNoteSchema);
      },
    });

    ontahi({
      storage: createInMemoryDataGraphStorage(),
      capabilities: {
        auth: {
          currentUserId: () => 'user-1',
        },
      },
      entities: [LegacyNote],
    });

    expect(boundUserId).toBe('user-1');
  });

  it('composes relation modules without presenting them to storage as entities', () => {
    const Book = entity({
      name: 'RelationModuleBook',
      fields: {
        id: field.id(),
      },
    });
    const Label = entity({
      name: 'RelationModuleLabel',
      fields: {
        id: field.id(),
        bookId: field.id(),
      },
    });
    const BookWithLabels = Book.hasMany('labels', Label);
    const BookLabels = relationModule({
      name: 'RelationModuleBookLabels',
      bind: app =>
        app.graph.defineRelation(BookWithLabels, 'labels', {
          entityName: 'RelationModuleBookLabels',
        }),
    });
    const boundEntitySets: string[][] = [];
    const storage = createInMemoryDataGraphStorage();

    const application = ontahi({
      storage: {
        ...storage,
        bindEntities: entities => {
          boundEntitySets.push(entities.map(entity => entity.name));
          storage.bindEntities?.(entities);
        },
      },
      entities: [Book, Label, BookLabels],
    });

    expect(application.graph.entityNames).toEqual([
      'RelationModuleBook',
      'RelationModuleLabel',
      'RelationModuleBookLabels',
    ]);
    expect(boundEntitySets).toEqual([['RelationModuleBook', 'RelationModuleLabel']]);
    expect(application.graph.entities.RelationModuleBookLabels.relation).toMatchObject({
      source: 'RelationModuleBook',
      name: 'labels',
      target: 'RelationModuleLabel',
    });
  });
});
