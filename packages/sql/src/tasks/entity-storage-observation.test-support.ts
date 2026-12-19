import { ontahi, type TaskRunIdentity } from '@ontahi/core/runtime/server';
import { deferredTaskRuntimeName } from '@ontahi/core/runtime/server/tasks';
import { Chunk, Deferred, Effect, Stream } from 'effect';
import { expect } from 'vitest';

import type { createEntityTasks } from './entity-storage.js';

type Binding = ReturnType<typeof createEntityTasks>;
const run = Effect.runPromise;

export async function verifyEntityTaskObservation(open: () => Binding | Promise<Binding>) {
  const writer = await open();
  const reader = await open();
  ontahi({ storage: writer.storage, entities: [writer.entity], tasks: writer.tasks });
  const app = ontahi({ storage: reader.storage, entities: [reader.entity], tasks: reader.tasks });
  const control = writer.tasks.storage;

  const observeWhile = async (ref: TaskRunIdentity, take: number, change: () => Promise<void>) => {
    const captured = await run(Deferred.make<void>());
    const resume = await run(Deferred.make<void>());
    const controller = new AbortController();
    const observed = run(
      Effect.either(
        app.app.task.observe(ref).pipe(
          Stream.tap(snapshot =>
            snapshot.status === 'queued'
              ? Deferred.succeed(captured, undefined).pipe(Effect.zipRight(Deferred.await(resume)))
              : Effect.void,
          ),
          Stream.take(take),
          Stream.runCollect,
          Effect.timeout('10 seconds'),
        ),
      ),
      { signal: controller.signal },
    );
    try {
      await Promise.race([
        run(Deferred.await(captured).pipe(Effect.timeout('5 seconds'))),
        observed.then(() => {
          throw new Error('Observation stopped before reading the baseline.');
        }),
      ]);
      await change();
      await run(Deferred.succeed(resume, undefined));
      return await observed;
    } finally {
      controller.abort();
      await Promise.allSettled([observed]);
    }
  };

  const ref = { taskId: 'EntityObservation', runId: 'ordered' };
  await run(
    control.create({
      ...ref,
      runtime: { name: deferredTaskRuntimeName },
      input: { private: 'input' },
      checkpoint: { version: 1, state: { step: 'private' } },
    }),
  );
  const progress = Array.from({ length: 70 }, (_, percent) => percent);
  const observed = await observeWhile(ref, progress.length + 4, async () => {
    for (const percent of progress)
      await run(control.update(ref, { status: 'running', progress: { percent } }));
    await run(control.update(ref, { status: 'waiting' }));
    await run(control.update(ref, { status: 'running' }));
    await run(control.update(ref, { status: 'completed', result: 'finished' }));
  });

  expect(observed._tag).toBe('Right');
  if (observed._tag === 'Left') throw observed.left;
  const snapshots = Chunk.toReadonlyArray(observed.right);
  expect(snapshots.map(snapshot => snapshot.status)).toEqual([
    'queued',
    ...progress.map(() => 'running'),
    'waiting',
    'running',
    'completed',
  ]);
  expect(snapshots.slice(1, 71).map(snapshot => snapshot.progress?.percent)).toEqual(progress);
  expect(snapshots.at(-1)?.result).toBe('finished');
  for (const snapshot of snapshots) {
    expect(snapshot).not.toHaveProperty('input');
    expect(snapshot).not.toHaveProperty('checkpoint');
  }

  const slow = { ...ref, runId: 'retention' };
  await run(control.create({ ...slow, runtime: { name: deferredTaskRuntimeName } }));
  const gap = await observeWhile(slow, 2, async () => {
    for (let i = 0; i < 257; i += 1)
      await run(control.update(slow, { status: 'running', progress: { message: String(i) } }));
  });
  expect(gap).toMatchObject({
    _tag: 'Left',
    left: { reason: 'task_observation_history_unavailable' },
  });
  // A new observer starts from the latest snapshot rather than the expired cursor.
  const latest = await run(app.app.task.observe(slow).pipe(Stream.take(1), Stream.runCollect));
  expect(Chunk.toReadonlyArray(latest)).toMatchObject([
    { status: 'running', progress: { message: '256' } },
  ]);
}
