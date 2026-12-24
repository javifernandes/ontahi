import { Effect, Fiber, Stream } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import {
  createInMemoryDataGraphRuntime,
  createEntityRef,
  createInMemoryDataGraphStorage,
  createUpdateCommandSpec,
  entity,
  field,
  mapEntity,
  query,
  Selection,
} from './index.js';

describe('data-graph runtime contract', () => {
  it('refreshes transaction-local observations after an authorized guarded update', async () => {
    const Book = entity('GuardedBook', { id: field.id(), title: field.string() });
    const Membership = entity('BookMembership', {
      id: field.id(),
      book: field.ref(Book),
    }).belongsTo('target', Book, { via: 'book' });
    const book = createEntityRef(Book, { id: 'book-1' });
    const runtime = createInMemoryDataGraphStorage({
      entities: [Book, Membership],
      dataset: {
        GuardedBook: [{ id: 'book-1', title: 'Initial' }],
        BookMembership: [{ id: 'member-1', book: book }],
      },
    }).createRuntime();
    const command = createUpdateCommandSpec(Book, { kind: 'all' }, { title: 'Updated' });
    const observations: unknown[] = [];
    await Effect.runPromise(
      runtime.transaction(child =>
        Effect.gen(function* () {
          const observer = yield* Effect.forkScoped(
            child.observe(query(Book), undefined).pipe(
              Stream.take(2),
              Stream.runForEach(value => Effect.sync(() => observations.push(value))),
            ),
          );
          yield* Effect.promise(() => vi.waitFor(() => expect(observations).toHaveLength(1)));
          const update = (member: string) => {
            const scope = Selection.where(Membership, row => row.id.eq(member)).through(
              'target',
            ).expression;
            if (scope.kind !== 'relation-image') throw new Error('Expected a relation image.');
            return child.runGuardedUpdate!({
              ...command,
              authorization: { target: book, scope },
            });
          };
          expect((yield* Effect.either(update('missing')))._tag).toBe('Left');
          yield* update('member-1');
          yield* Fiber.join(observer).pipe(Effect.timeout('500 millis'));
        }).pipe(Effect.scoped),
      ),
    );
    expect(observations).toEqual([
      [{ id: 'book-1', title: 'Initial' }],
      [{ id: 'book-1', title: 'Updated' }],
    ]);
  });
  it('allows the in-memory runtime to satisfy the shared runtime interface', async () => {
    const Book = entity('Book', {
      id: field.id(),
      slug: field.string(),
    });

    mapEntity(Book).toTable('books');

    const runtime = createInMemoryDataGraphRuntime({
      dataset: {
        Book: [{ id: 'book-1', slug: 'progbook' }],
      },
    });

    const result = await Effect.runPromise(
      runtime.get(
        query(Book).where(book => book.slug.eq('progbook')),
        undefined,
      ),
    );

    expect(result).toEqual({
      id: 'book-1',
      slug: 'progbook',
    });
  });

  it('observes complete Query results as successful commands change membership and order', async () => {
    const Book = entity('Book', {
      id: field.id(),
      title: field.string(),
      published: field.boolean(),
    });
    const runtime = createInMemoryDataGraphRuntime({
      dataset: {
        Book: [
          { id: 'book-1', title: 'Beta', published: true },
          { id: 'book-2', title: 'Alpha', published: false },
        ],
      },
    });
    const publishedBooks = query(Book)
      .where(book => book.published.eq(true))
      .select(book => ({ id: book.id, title: book.title }))
      .orderBy(book => book.title.asc());
    const observations: Array<Array<{ id: string; title: string }>> = [];
    const observationFiber = Effect.runFork(
      runtime.observe(publishedBooks, undefined).pipe(
        Stream.take(3),
        Stream.runForEach(value => Effect.sync(() => observations.push(value))),
      ),
    );

    await vi.waitFor(() => expect(observations).toEqual([[{ id: 'book-1', title: 'Beta' }]]));

    await Effect.runPromise(
      runtime.runCommand(
        createUpdateCommandSpec(
          Book,
          query(Book)
            .where(book => book.id.eq('book-2'))
            .build().selection,
          { published: true },
        ),
      ),
    );
    await vi.waitFor(() =>
      expect(observations).toEqual([
        [{ id: 'book-1', title: 'Beta' }],
        [
          { id: 'book-2', title: 'Alpha' },
          { id: 'book-1', title: 'Beta' },
        ],
      ]),
    );

    await Effect.runPromise(
      runtime.runCommand(
        createUpdateCommandSpec(
          Book,
          query(Book)
            .where(book => book.id.eq('book-1'))
            .build().selection,
          { published: false },
        ),
      ),
    );
    await Effect.runPromise(Fiber.join(observationFiber));

    expect(observations).toEqual([
      [{ id: 'book-1', title: 'Beta' }],
      [
        { id: 'book-2', title: 'Alpha' },
        { id: 'book-1', title: 'Beta' },
      ],
      [{ id: 'book-2', title: 'Alpha' }],
    ]);
  });

  it('shares observations across storage runtimes and publishes only committed transactions', async () => {
    const Book = entity('Book', {
      id: field.id(),
      title: field.string(),
      published: field.boolean(),
    });
    const storage = createInMemoryDataGraphStorage({
      entities: [Book],
      dataset: {
        Book: [{ id: 'book-1', title: 'Initial', published: false }],
      },
    });
    const observingRuntime = storage.createRuntime();
    const mutatingRuntime = storage.createRuntime();
    const books = query(Book).select(book => ({
      id: book.id,
      title: book.title,
      published: book.published,
    }));
    const observations: Array<Array<{ id: string; title: string; published: boolean }>> = [];
    const observationFiber = Effect.runFork(
      observingRuntime.observe(books, undefined).pipe(
        Stream.take(2),
        Stream.runForEach(value => Effect.sync(() => observations.push(value))),
      ),
    );
    const selectBook = query(Book)
      .where(book => book.id.eq('book-1'))
      .build().selection;

    await vi.waitFor(() => expect(observations).toHaveLength(1));

    const failedTransaction = mutatingRuntime.transaction(transactionRuntime =>
      transactionRuntime
        .runCommand(createUpdateCommandSpec(Book, selectBook, { published: true }))
        .pipe(Effect.zipRight(Effect.fail('rollback'))),
    );
    const failedResult = await Effect.runPromise(Effect.either(failedTransaction));
    expect(failedResult._tag).toBe('Left');
    if (failedResult._tag === 'Left') expect(failedResult.left).toBe('rollback');
    expect(observations).toHaveLength(1);

    await Effect.runPromise(
      mutatingRuntime.transaction(transactionRuntime =>
        transactionRuntime.runCommand(
          createUpdateCommandSpec(Book, selectBook, { title: 'Committed' }),
        ),
      ),
    );
    await Effect.runPromise(Fiber.join(observationFiber));

    expect(observations).toEqual([
      [{ id: 'book-1', title: 'Initial', published: false }],
      [{ id: 'book-1', title: 'Committed', published: false }],
    ]);
  });
});
