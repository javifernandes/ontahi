import { Effect } from 'effect';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  createInMemoryDataGraphRuntime,
  createEntityRef,
  entity,
  field,
  graphSchema,
  value,
  type EntityRef,
} from '../../data-graph/index.js';

import { createRecursiveEntityView } from '../../model/query/view.js';

import {
  createDataGraphArchitectureAdapter,
  defineDomainOperation,
  defineDomainOperationsForEntity,
  failOperation,
  getCurrentOperationExecutionAttempt,
  getCurrentInvocationContext,
  modelOperation,
  PersistenceFailedError,
  runServerDomainOperationRaw,
  withInvocationContext,
  type OperationFailure,
  type ModelProvider,
} from './index.js';

describe('server Domain Operation Ref resolution', () => {
  it('reads a view by a composite reference locator and preserves storage failures', async () => {
    const Student = entity('ReadViewStudent', { id: field.id() });
    const Course = entity('ReadViewCourse', { id: field.id() });
    const Enrollment = entity('ReadViewEnrollment', {
      student: field.ref(Student),
      course: field.ref(Course),
      note: field.string(),
    })
      .locators({ identity: ['student', 'course'] })
      .identity('identity');
    const Summary = createRecursiveEntityView(Enrollment, 'Summary', { note: true });
    const runtime = createInMemoryDataGraphRuntime({
      dataset: {
        ReadViewEnrollment: [
          { student: 'student-1', course: 'course-2', note: 'Other course' },
          { student: 'student-1', course: 'course-1', note: 'Enrolled' },
        ],
      },
    });
    const graph = createDataGraphArchitectureAdapter<
      unknown,
      unknown,
      undefined,
      undefined,
      typeof runtime
    >({ createRuntime: () => runtime });
    const inspect = defineDomainOperationsForEntity(
      Enrollment,
      {
        inspect: defineDomainOperation({
          input: graphSchema.object({ enrollment: graphSchema.ref(Enrollment) }),
          concerns: [graph.withRuntime()],
          run: ({ enrollment }) => Effect.either(enrollment.read(Summary)),
        }),
      },
      { exposure: 'server-only', layer: 'tests.ref-view.read' },
    ).inspect;
    const input = {
      enrollment: createEntityRef(Enrollment, {
        student: createEntityRef(Student, { id: 'student-1' }),
        course: createEntityRef(Course, { id: 'course-1' }),
      }),
    };

    await expect(runServerDomainOperationRaw(inspect, input)).resolves.toMatchObject({
      success: true,
      data: { _tag: 'Right', right: { note: 'Enrolled' } },
    });

    const cause = new Error('storage unavailable');
    const get = vi.spyOn(runtime, 'get');
    get.mockReturnValueOnce(Effect.fail(cause) as never);
    try {
      const result = await runServerDomainOperationRaw(inspect, input);
      expect(result).toMatchObject({
        success: true,
        data: { _tag: 'Left', left: { cause } },
      });
      if (!result.success || result.data?._tag !== 'Left') {
        throw new Error('Expected the read to fail with a runtime error.');
      }
      const error = result.data.left;
      expect(error).toBeInstanceOf(PersistenceFailedError);
      expect(error.cause).toBe(cause);

      get.mockReturnValueOnce(Effect.fail(error) as never);
      const alreadyNormalized = await runServerDomainOperationRaw(inspect, input);
      if (!alreadyNormalized.success || alreadyNormalized.data?._tag !== 'Left') {
        throw new Error('Expected the read to preserve the runtime error.');
      }
      expect(alreadyNormalized.data.left).toBe(error);
    } finally {
      get.mockRestore();
    }
  });

  it('materializes existing participants through the authorized Data Graph Query runtime', async () => {
    const Book = entity('QueriedExistingOperationBook', {
      id: field.id(),
      title: field.string(),
    });
    const runtime = createInMemoryDataGraphRuntime({
      dataset: {
        QueriedExistingOperationBook: [{ id: 'book-1', title: 'Programming Book' }],
      },
    });
    const graph = createDataGraphArchitectureAdapter<
      unknown,
      unknown,
      undefined,
      undefined,
      typeof runtime
    >({ createRuntime: () => runtime });
    const inspect = defineDomainOperationsForEntity(
      Book,
      {
        inspect: defineDomainOperation({
          input: graphSchema.object({ book: graphSchema.existingRef(Book) }),
          concerns: [graph.withRuntime()],
          run: ({ book }) => Effect.succeed({ title: book.title, ref: book.ref }),
        }),
      },
      { exposure: 'server-only', layer: 'tests.existing-ref.query' },
    ).inspect;
    const book = createEntityRef(Book, { id: 'book-1' });

    const result = await runServerDomainOperationRaw(inspect, { book });

    expect(result).toEqual({
      success: true,
      data: { title: 'Programming Book', ref: book },
    });
  });

  it('materializes existing Ref participants once and preserves their portable identity', async () => {
    const Book = entity('ExistingOperationBook', {
      id: field.id(),
      title: field.string(),
    });
    const row = { id: 'book-1', title: 'Programming Book' };
    const load = vi.fn(() => Effect.promise(() => Promise.resolve(row)));
    const existingBook = graphSchema.existingRef(Book).resolveWith(load);
    const inspect = defineDomainOperationsForEntity(
      Book,
      {
        inspect: defineDomainOperation({
          input: value('ExistingOperationInput', {
            first: existingBook,
            second: existingBook,
          }),
          run: ({ first, second }) => {
            expectTypeOf(first.id).toEqualTypeOf<string>();
            expectTypeOf(first.title).toEqualTypeOf<string>();
            expectTypeOf(first.ref).toEqualTypeOf<EntityRef<'ExistingOperationBook'>>();
            expectTypeOf(first).not.toHaveProperty('resolve');

            return Effect.succeed({
              firstRef: first.ref,
              firstKeys: Object.keys(first),
              sameResolution: first.title === second.title,
              secondRef: second.ref,
            });
          },
        }),
      },
      { exposure: 'server-only', layer: 'tests.existing-ref.materialization' },
    ).inspect;
    const book = createEntityRef(Book, { id: 'book-1' });

    const result = await runServerDomainOperationRaw(inspect, { first: book, second: book });

    expect(result).toEqual({
      success: true,
      data: {
        firstRef: book,
        firstKeys: ['id', 'title'],
        sameResolution: true,
        secondRef: book,
      },
    });
    expect(load).toHaveBeenCalledOnce();
    expect(row).not.toHaveProperty('ref');
    expect(book).toEqual({
      kind: 'entity-ref',
      entityName: 'ExistingOperationBook',
      locator: { id: 'book-1' },
    });
  });

  it('fails conventionally before the body when an existing Ref is not visible', async () => {
    const Book = entity('MissingExistingOperationBook', { id: field.id() });
    const body = vi.fn(() => Effect.succeed({ reached: true }));
    const inspect = defineDomainOperationsForEntity(
      Book,
      {
        inspect: defineDomainOperation({
          input: graphSchema.object({
            book: graphSchema.existingRef(Book).resolveWith(() => Effect.succeed(null)),
          }),
          run: body,
        }),
      },
      { exposure: 'server-only', layer: 'tests.existing-ref.missing' },
    ).inspect;

    const result = await runServerDomainOperationRaw(inspect, {
      book: createEntityRef(Book, { id: 'missing' }),
    });

    expect(result).toEqual({
      success: false,
      reason: 'entity_not_found',
      message: 'Referenced MissingExistingOperationBook was not found.',
      entityName: 'MissingExistingOperationBook',
      inputPath: 'book',
      error: 'Referenced MissingExistingOperationBook was not found.',
      errorType: 'entity_not_found',
    });
    expect(body).not.toHaveBeenCalled();
  });

  it('skips absent optional and nullable existing participants', async () => {
    const Book = entity('OptionalExistingOperationBook', { id: field.id() });
    const load = vi.fn(() => Effect.succeed({ id: 'book-1' }));
    const existingBook = graphSchema.existingRef(Book).resolveWith(load);
    const inspect = defineDomainOperationsForEntity(
      Book,
      {
        inspect: defineDomainOperation({
          input: graphSchema.object({
            nullableBook: graphSchema.nullable(existingBook),
            optionalBook: graphSchema.optional(existingBook),
          }),
          run: ({ nullableBook, optionalBook }) => Effect.succeed({ nullableBook, optionalBook }),
        }),
      },
      { exposure: 'server-only', layer: 'tests.existing-ref.optional' },
    ).inspect;

    const result = await runServerDomainOperationRaw(inspect, { nullableBook: null });

    expect(result).toEqual({ success: true, data: { nullableBook: null } });
    expect(load).not.toHaveBeenCalled();
  });

  it('rejects unsupported nested and durable existing Ref declarations', () => {
    const Book = entity('UnsupportedExistingOperationBook', { id: field.id() });

    expect(() =>
      defineDomainOperation({
        input: graphSchema.object({
          nested: graphSchema.object({ book: graphSchema.existingRef(Book) }),
        }),
        run: () => Effect.void,
      }),
    ).toThrow(
      'Operation input field "nested" nests graphSchema.existingRef(...); only direct top-level fields are supported.',
    );
    expect(() =>
      defineDomainOperation({
        input: graphSchema.object({
          books: graphSchema.array(graphSchema.existingRef(Book)),
        }),
        run: () => Effect.void,
      }),
    ).toThrow(
      'Operation input field "books" nests graphSchema.existingRef(...); only direct top-level fields are supported.',
    );
    expect(() =>
      defineDomainOperation({
        durable: { runtime: 'in-process' },
        input: graphSchema.object({ book: graphSchema.existingRef(Book) }),
        run: () => Effect.void,
      } as never),
    ).toThrow(
      'Durable Domain Operations cannot use graphSchema.existingRef(...) until deferred resolution lifecycle semantics are defined.',
    );
  });

  it('shares nested resolveWith work through the UnitOfWork and honors invalidation', async () => {
    const Book = entity('UnitOfWorkBook', {
      id: field.id(),
      title: field.string(),
    });
    let queryCount = 0;
    const load = vi.fn(ref => Effect.sync(() => ({ ref, sequence: (queryCount += 1) })));
    const input = graphSchema.object({ book: graphSchema.ref(Book).resolveWith(load) });
    const inner = defineDomainOperationsForEntity(
      Book,
      {
        resolve: defineDomainOperation({
          input,
          run: ({ book }) => book.resolve(),
        }),
      },
      { exposure: 'server-only', layer: 'tests.unit-of-work.ref-resolution' },
    ).resolve;
    const operations = defineDomainOperationsForEntity(
      Book,
      {
        resolveNested: defineDomainOperation({
          input,
          run: ({ book }) =>
            Effect.gen(function* () {
              const first = yield* book.resolve();
              const nested = yield* Effect.promise(() =>
                runServerDomainOperationRaw(inner, { book }),
              );
              if (!nested.success) return yield* Effect.die(new Error(nested.error));
              book.invalidate();
              const afterInvalidation = yield* book.resolve();
              const refreshed = yield* book.refresh();
              return { afterInvalidation, first, nested: nested.data, refreshed };
            }),
        }),
      },
      { exposure: 'server-only', layer: 'tests.unit-of-work.ref-resolution' },
    );
    const book = createEntityRef(Book, { id: 'book-1' });

    const firstRun = await runServerDomainOperationRaw(operations.resolveNested, { book });
    const secondRun = await runServerDomainOperationRaw(operations.resolveNested, { book });

    expect(firstRun).toEqual({
      success: true,
      data: {
        first: { ref: book, sequence: 1 },
        nested: { ref: book, sequence: 1 },
        afterInvalidation: { ref: book, sequence: 2 },
        refreshed: { ref: book, sequence: 3 },
      },
    });
    expect(secondRun).toEqual({
      success: true,
      data: {
        first: { ref: book, sequence: 4 },
        nested: { ref: book, sequence: 4 },
        afterInvalidation: { ref: book, sequence: 5 },
        refreshed: { ref: book, sequence: 6 },
      },
    });
    expect(load).toHaveBeenCalledTimes(6);
    expect(queryCount).toBe(6);
  });

  it('keeps resolver projections isolated for the same Ref', async () => {
    const Book = entity('UnitOfWorkProjectedBook', {
      id: field.id(),
      title: field.string(),
    });
    const loadSummary = vi.fn(() => Effect.succeed({ title: 'Programming Book' }));
    const loadDetails = vi.fn(() => Effect.succeed({ pageCount: 320 }));
    const operations = defineDomainOperationsForEntity(
      Book,
      {
        inspect: defineDomainOperation({
          input: graphSchema.object({
            detailBook: graphSchema.ref(Book).resolveWith(loadDetails),
            summaryBook: graphSchema.ref(Book).resolveWith(loadSummary),
          }),
          run: ({ detailBook, summaryBook }) =>
            Effect.all({
              details: detailBook.resolve(),
              summary: summaryBook.resolve(),
            }),
        }),
      },
      { exposure: 'server-only', layer: 'tests.unit-of-work.ref-projections' },
    );
    const book = createEntityRef(Book, { id: 'book-1' });

    const result = await runServerDomainOperationRaw(operations.inspect, {
      detailBook: book,
      summaryBook: book,
    });

    expect(result).toEqual({
      success: true,
      data: {
        details: { pageCount: 320 },
        summary: { title: 'Programming Book' },
      },
    });
    expect(loadDetails).toHaveBeenCalledOnce();
    expect(loadSummary).toHaveBeenCalledOnce();
  });

  it('does not reuse a resolution across Principal boundaries in one resource scope', async () => {
    const Book = entity('UnitOfWorkAuthorizedBook', {
      id: field.id(),
      title: field.string(),
    });
    const load = vi.fn(() =>
      Effect.sync(() => ({
        subject: getCurrentInvocationContext()?.principal?.subject ?? 'anonymous',
      })),
    );
    const input = graphSchema.object({ book: graphSchema.ref(Book).resolveWith(load) });
    const inner = defineDomainOperationsForEntity(
      Book,
      {
        inspect: defineDomainOperation({
          input,
          run: ({ book }) => book.resolve(),
        }),
      },
      { exposure: 'server-only', layer: 'tests.unit-of-work.ref-authority' },
    ).inspect;
    const outer = defineDomainOperationsForEntity(
      Book,
      {
        inspect: defineDomainOperation({
          input,
          run: ({ book }) =>
            Effect.gen(function* () {
              const first = yield* book.resolve();
              const nested = yield* Effect.promise(() =>
                withInvocationContext({ principal: { kind: 'user', subject: 'reader-2' } }, () =>
                  runServerDomainOperationRaw(inner, { book }),
                ),
              );
              if (!nested.success) return yield* Effect.die(new Error(nested.error));
              const restored = yield* book.resolve();
              return { first, nested: nested.data, restored };
            }),
        }),
      },
      { exposure: 'server-only', layer: 'tests.unit-of-work.ref-authority' },
    ).inspect;
    const book = createEntityRef(Book, { id: 'book-1' });

    const result = await withInvocationContext(
      { principal: { kind: 'user', subject: 'reader-1' } },
      () => runServerDomainOperationRaw(outer, { book }),
    );

    expect(result).toEqual({
      success: true,
      data: {
        first: { subject: 'reader-1' },
        nested: { subject: 'reader-2' },
        restored: { subject: 'reader-1' },
      },
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps runtime Ref methods off the caller value and its portable serialization', async () => {
    const Book = entity('UnitOfWorkPortableBook', {
      id: field.id(),
      title: field.string(),
    });
    const inspect = defineDomainOperationsForEntity(
      Book,
      {
        inspect: defineDomainOperation({
          input: graphSchema.object({
            book: graphSchema.ref(Book).resolveWith(ref => Effect.succeed({ ref })),
          }),
          run: ({ book }) =>
            Effect.succeed({
              enumerableKeys: Object.keys(book),
              json: JSON.stringify(book),
              methods: [typeof book.resolve, typeof book.invalidate, typeof book.refresh],
            }),
        }),
      },
      { exposure: 'server-only', layer: 'tests.unit-of-work.ref-portability' },
    ).inspect;
    const book = createEntityRef(Book, { id: 'book-1' });

    const result = await runServerDomainOperationRaw(inspect, { book });

    expect(result).toEqual({
      success: true,
      data: {
        enumerableKeys: ['kind', 'entityName', 'locator'],
        json: JSON.stringify(book),
        methods: ['function', 'function', 'function'],
      },
    });
    expect(book).not.toHaveProperty('resolve');
    expect(book).not.toHaveProperty('invalidate');
    expect(book).not.toHaveProperty('refresh');
  });

  it('hydrates only direct Ref fields declared at the Operation input root', async () => {
    const Book = entity('UnitOfWorkTopLevelBook', {
      id: field.id(),
    });
    const inspect = defineDomainOperationsForEntity(
      Book,
      {
        inspect: defineDomainOperation({
          input: graphSchema.object({
            books: graphSchema.array(graphSchema.ref(Book)),
            direct: graphSchema.ref(Book),
            nested: graphSchema.object({ book: graphSchema.ref(Book) }),
            payload: graphSchema.json<EntityRef<'UnitOfWorkTopLevelBook', { id: string }>>(),
          }),
          run: ({ books, direct, nested, payload }) => {
            type NestedBook = typeof nested.book;
            type BookItem = (typeof books)[number];

            expectTypeOf(direct).toHaveProperty('resolve');
            expectTypeOf<NestedBook>().not.toHaveProperty('resolve');
            expectTypeOf<BookItem>().not.toHaveProperty('resolve');
            expectTypeOf(payload).not.toHaveProperty('resolve');

            return Effect.succeed({
              arrayMethod: typeof (books[0] as { resolve?: unknown }).resolve,
              directMethod: typeof direct.resolve,
              nestedMethod: typeof (nested.book as { resolve?: unknown }).resolve,
              payloadMethod: typeof (payload as { resolve?: unknown }).resolve,
            });
          },
        }),
      },
      { exposure: 'server-only', layer: 'tests.unit-of-work.top-level-refs' },
    ).inspect;
    const book = createEntityRef(Book, { id: 'book-1' });

    const result = await runServerDomainOperationRaw(inspect, {
      books: [book],
      direct: book,
      nested: { book },
      payload: book,
    });

    expect(result).toEqual({
      success: true,
      data: {
        arrayMethod: 'undefined',
        directMethod: 'function',
        nestedMethod: 'undefined',
        payloadMethod: 'undefined',
      },
    });
  });

  it('preserves optional and nullable schema-native Refs', async () => {
    const Book = entity('UnitOfWorkOptionalBook', {
      id: field.id(),
    });
    const inspect = defineDomainOperationsForEntity(
      Book,
      {
        inspect: defineDomainOperation({
          input: graphSchema.object({
            nullableBook: graphSchema.nullable(graphSchema.ref(Book)),
            optionalBook: graphSchema.optional(graphSchema.ref(Book)),
          }),
          run: input => Effect.succeed(input),
        }),
      },
      { exposure: 'server-only', layer: 'tests.unit-of-work.optional-refs' },
    ).inspect;

    const result = await runServerDomainOperationRaw(inspect, { nullableBook: null });

    expect(result).toEqual({ success: true, data: { nullableBook: null } });
  });
});

describe('server Domain Operation Effect generator authoring', () => {
  it('accepts Effect.fn bodies without an Effect.gen wrapper', async () => {
    const calculate = defineDomainOperationsForEntity(
      'EffectFnCalculator',
      {
        calculate: defineDomainOperation({
          input: graphSchema.object({ value: field.integer() }),
          run: Effect.fn(function* ({ value }) {
            expectTypeOf(value).toEqualTypeOf<number>();
            const increment = yield* Effect.succeed(1);
            return { result: value + increment };
          }),
        }),
      },
      { exposure: 'server-only', layer: 'tests.operation.effect-fn' },
    ).calculate;

    await expect(runServerDomainOperationRaw(calculate, { value: 2 })).resolves.toEqual({
      success: true,
      data: { result: 3 },
    });
  });

  it('accepts a direct Effect generator with contextually typed input', async () => {
    const events: string[] = [];
    const calculate = defineDomainOperationsForEntity(
      'EffectGeneratorCalculator',
      {
        calculate: defineDomainOperation({
          input: graphSchema.object({ value: field.integer() }),
          *run({ value }) {
            expectTypeOf(value).toEqualTypeOf<number>();
            events.push('body');
            const increment = yield* Effect.succeed(1);
            return { result: value + increment };
          },
        }),
      },
      { exposure: 'server-only', layer: 'tests.operation.effect-generator' },
    ).calculate;

    expect(events).toEqual([]);
    await expect(runServerDomainOperationRaw(calculate, { value: 2 })).resolves.toEqual({
      success: true,
      data: { result: 3 },
    });
    expect(events).toEqual(['body']);
  });

  it('preserves failures yielded by a direct Effect generator', async () => {
    const calculate = defineDomainOperationsForEntity(
      'FailingEffectGeneratorCalculator',
      {
        calculate: defineDomainOperation({
          input: graphSchema.object({ value: field.integer() }),
          *run({ value }) {
            if (value < 0) {
              return yield* failOperation('negative_value', 'Value must not be negative.', {
                value,
              });
            }
            return { result: value };
          },
        }),
      },
      { exposure: 'server-only', layer: 'tests.operation.effect-generator-failure' },
    ).calculate;

    await expect(runServerDomainOperationRaw(calculate, { value: -1 })).resolves.toEqual({
      success: false,
      reason: 'negative_value',
      message: 'Value must not be negative.',
      value: -1,
      error: 'Value must not be negative.',
      errorType: 'negative_value',
    });
  });
});

describe('server Domain Operation execution resilience', () => {
  it('retries an explicitly allowed typed failure within one invocation', async () => {
    let attempts = 0;
    const analyze = defineDomainOperationsForEntity(
      'ResilientAnalysis',
      {
        analyze: defineDomainOperation({
          execution: {
            retry: {
              maxAttempts: 3,
              when: ['dependency_unavailable'],
            },
          },
          run: () => {
            attempts += 1;
            return attempts < 3
              ? failOperation('dependency_unavailable', 'Dependency is temporarily unavailable.')
              : Effect.succeed({ summary: 'ready' });
          },
        }),
      },
      { exposure: 'server-only', layer: 'tests.operation.retry' },
    ).analyze;

    await expect(runServerDomainOperationRaw(analyze, {})).resolves.toEqual({
      success: true,
      data: { summary: 'ready' },
    });
    expect(attempts).toBe(3);
  });

  it('does not retry a typed failure outside the allowlist', async () => {
    let rejectInput = true;
    const run = vi.fn(
      (): Effect.Effect<
        { summary: string },
        OperationFailure<'input_rejected' | 'dependency_unavailable'>
      > =>
        rejectInput
          ? failOperation('input_rejected', 'Input was rejected.')
          : failOperation('dependency_unavailable', 'Dependency is temporarily unavailable.'),
    );
    const analyze = defineDomainOperationsForEntity(
      'SelectiveRetryAnalysis',
      {
        analyze: defineDomainOperation({
          execution: {
            retry: {
              maxAttempts: 3,
              when: ['dependency_unavailable'],
            },
          },
          run,
        }),
      },
      { exposure: 'server-only', layer: 'tests.operation.retry-selective' },
    ).analyze;

    await expect(runServerDomainOperationRaw(analyze, {})).resolves.toMatchObject({
      success: false,
      reason: 'input_rejected',
    });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('exhausts the declared total attempt budget and returns the typed failure', async () => {
    const succeed = false;
    const run = vi.fn(() =>
      succeed
        ? Effect.succeed({ summary: 'unreachable' })
        : failOperation('dependency_unavailable', 'Dependency is temporarily unavailable.'),
    );
    const analyze = defineDomainOperationsForEntity(
      'ExhaustedRetryAnalysis',
      {
        analyze: defineDomainOperation({
          execution: {
            retry: {
              maxAttempts: 2,
              when: ['dependency_unavailable'],
            },
          },
          run,
        }),
      },
      { exposure: 'server-only', layer: 'tests.operation.retry-exhausted' },
    ).analyze;

    await expect(runServerDomainOperationRaw(analyze, {})).resolves.toMatchObject({
      success: false,
      reason: 'dependency_unavailable',
    });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('waits for a bounded fixed backoff before the next attempt', async () => {
    vi.useFakeTimers();
    try {
      let attempts = 0;
      const analyze = defineDomainOperationsForEntity(
        'BackoffAnalysis',
        {
          analyze: defineDomainOperation({
            execution: {
              retry: {
                maxAttempts: 2,
                when: ['dependency_unavailable'],
                backoff: { kind: 'fixed', delayMs: 50 },
              },
            },
            run: () => {
              attempts += 1;
              return attempts === 1
                ? failOperation('dependency_unavailable', 'Dependency is temporarily unavailable.')
                : Effect.succeed({ summary: 'ready' });
            },
          }),
        },
        { exposure: 'server-only', layer: 'tests.operation.retry-backoff' },
      ).analyze;

      const result = runServerDomainOperationRaw(analyze, {});
      await vi.advanceTimersByTimeAsync(49);
      expect(attempts).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(result).resolves.toMatchObject({ success: true });
      expect(attempts).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('caps exponential backoff while preserving the total attempt budget', async () => {
    vi.useFakeTimers();
    try {
      let attempts = 0;
      const analyze = defineDomainOperationsForEntity(
        'ExponentialBackoffAnalysis',
        {
          analyze: defineDomainOperation({
            execution: {
              retry: {
                maxAttempts: 3,
                when: ['dependency_unavailable'],
                backoff: { kind: 'exponential', initialMs: 10, multiplier: 2, maxMs: 15 },
              },
            },
            run: () => {
              attempts += 1;
              return attempts < 3
                ? failOperation('dependency_unavailable', 'Dependency is temporarily unavailable.')
                : Effect.succeed({ summary: 'ready' });
            },
          }),
        },
        { exposure: 'server-only', layer: 'tests.operation.retry-exponential-backoff' },
      ).analyze;

      const result = runServerDomainOperationRaw(analyze, {});
      await vi.advanceTimersByTimeAsync(10);
      expect(attempts).toBe(2);
      await vi.advanceTimersByTimeAsync(14);
      expect(attempts).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      await expect(result).resolves.toMatchObject({ success: true });
      expect(attempts).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('server Domain Operation implementation variants', () => {
  const AnalysisInput = graphSchema.object({ text: field.nonEmptyString({ trim: true }) });
  const AnalysisOutput = graphSchema.object({ summary: field.nonEmptyString({ trim: true }) });

  it('selects a declared implementation without changing the Operation contract', async () => {
    const selectedAttempts: Array<ReturnType<typeof getCurrentOperationExecutionAttempt>> = [];
    const generate = vi.fn<ModelProvider['generate']>().mockResolvedValue({
      summary: 'model analysis',
    });
    const implementations = {
      local: {
        kind: 'code',
        run: ({ text }: { text: string }) => Effect.succeed({ summary: `local: ${text}` }),
      },
      model: {
        kind: 'model',
        run: modelOperation({
          provider: { generate },
          operation: {
            id: 'Analysis.summarize',
            input: AnalysisInput,
            output: AnalysisOutput,
          },
          instructions: 'Summarize the supplied text.',
          context: () => Effect.succeed({ purpose: 'test' }),
        }),
      },
    };
    const defineAnalysis = (use: 'local' | 'model') =>
      defineDomainOperationsForEntity(
        'Analysis',
        {
          summarize: defineDomainOperation({
            input: AnalysisInput,
            output: AnalysisOutput,
            implementations,
            dispatch: { use },
            concerns: [
              {
                run: (_runtime, next) =>
                  next.pipe(
                    Effect.tap(() =>
                      Effect.sync(() => {
                        selectedAttempts.push(getCurrentOperationExecutionAttempt());
                      }),
                    ),
                  ),
              },
            ],
          }),
        },
        { exposure: 'server-only', layer: 'tests.operation.implementation-variants' },
      ).summarize;

    const local = defineAnalysis('local');
    const model = defineAnalysis('model');

    await expect(runServerDomainOperationRaw(local, { text: 'evidence' })).resolves.toEqual({
      success: true,
      data: { summary: 'local: evidence' },
    });
    await expect(runServerDomainOperationRaw(model, { text: 'evidence' })).resolves.toEqual({
      success: true,
      data: { summary: 'model analysis' },
    });
    expect(local.id).toBe(model.id);
    expect(selectedAttempts.map(attempt => attempt?.implementation)).toEqual([
      { id: 'local', kind: 'code' },
      { id: 'model', kind: 'model' },
    ]);
    expect(generate).toHaveBeenCalledOnce();
  });

  it('rejects an unknown static implementation selection', () => {
    expect(() =>
      defineDomainOperation({
        implementations: {
          local: { run: () => Effect.succeed({ summary: 'local' }) },
        },
        dispatch: { use: 'missing' },
      } as never),
    ).toThrow('unknown implementation "missing"');
  });

  it('can execute a selected implementation directly outside an Operation runtime context', async () => {
    const summarize = defineDomainOperation({
      implementations: {
        local: { run: () => Effect.succeed({ summary: 'local' }) },
      },
      dispatch: { use: 'local' },
    });

    await expect(
      Effect.runPromise(summarize.run({}) as Effect.Effect<{ summary: string }>),
    ).resolves.toEqual({ summary: 'local' });
  });

  it('rejects ambiguous or absent implementation declarations', () => {
    expect(() =>
      defineDomainOperation({
        run: () => Effect.succeed({ summary: 'direct' }),
        implementations: {
          local: { run: () => Effect.succeed({ summary: 'local' }) },
        },
        dispatch: { use: 'local' },
      } as never),
    ).toThrow('cannot declare both run and implementations');
    expect(() => defineDomainOperation({} as never)).toThrow(
      'must declare run or implementations with dispatch',
    );
    expect(() =>
      defineDomainOperation({
        run: () => Effect.succeed({ summary: 'direct' }),
        dispatch: { use: 'local' },
      } as never),
    ).toThrow('cannot declare dispatch without implementations');
    expect(() =>
      defineDomainOperation({
        implementations: {
          local: { run: () => Effect.succeed({ summary: 'local' }) },
        },
      } as never),
    ).toThrow('must declare dispatch when implementations are declared');
  });

  it('attributes the selected implementation independently on every retry attempt', async () => {
    const attempts: Array<ReturnType<typeof getCurrentOperationExecutionAttempt>> = [];
    const analyze = defineDomainOperationsForEntity(
      'RetryingVariantAnalysis',
      {
        summarize: defineDomainOperation({
          execution: { retry: { maxAttempts: 2, when: ['temporary'] } },
          implementations: {
            local: {
              kind: 'code',
              run: () => {
                attempts.push(getCurrentOperationExecutionAttempt());
                return attempts.length === 1
                  ? failOperation('temporary', 'Try again.')
                  : Effect.succeed({ summary: 'ready' });
              },
            },
          },
          dispatch: { use: 'local' },
        }),
      },
      { exposure: 'server-only', layer: 'tests.operation.implementation-variant-retry' },
    ).summarize;

    await expect(runServerDomainOperationRaw(analyze, {})).resolves.toEqual({
      success: true,
      data: { summary: 'ready' },
    });
    expect(attempts.map(attempt => attempt?.implementation)).toEqual([
      { id: 'local', kind: 'code' },
      { id: 'local', kind: 'code' },
    ]);
    expect(new Set(attempts.map(attempt => attempt?.attemptId)).size).toBe(2);
  });
});
