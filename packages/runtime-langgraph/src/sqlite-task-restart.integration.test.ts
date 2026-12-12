import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { taskEventWaitSubscriptionId, type TaskSnapshot } from '@ontahi/core/runtime/server/tasks';
import { createSqliteEventRuntime, type SqliteEventDatabase } from '@ontahi/sqlite/events';
import { createSqliteTaskStorage, type SqliteTaskDatabase } from '@ontahi/sqlite/tasks';
import { Effect, Fiber, Stream } from 'effect';
import { expect, it, vi } from 'vitest';

const sqlite = process.getBuiltinModule('node:sqlite') as
  | {
      DatabaseSync: new (
        filename: string,
      ) => SqliteEventDatabase & SqliteTaskDatabase & { close(): void };
    }
  | undefined;

const startWorker = (
  filename: string,
  role: 'first' | 'replacement' | 'event-first' | 'event-replacement',
) => {
  const process = fork(
    fileURLToPath(new URL('../test/fixtures/sqlite-task-worker.mjs', import.meta.url)),
    [filename, role],
    { execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
  );
  let diagnostics = '';
  process.stderr?.setEncoding('utf8').on('data', chunk => {
    diagnostics += chunk;
  });
  const exited = once(process, 'exit');
  return { process, exited, diagnostics: () => diagnostics };
};

it.skipIf(!sqlite)(
  'observes SQLite Task snapshots across processes and resumes a killed worker after lease expiry',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-task-workers-'));
    const filename = join(directory, 'tasks.sqlite');
    const database = new sqlite!.DatabaseSync(filename);
    database.exec('PRAGMA busy_timeout = 5000');
    const storage = createSqliteTaskStorage({ database, observationPollMs: 10 });
    const ref = { taskId: 'LangGraph.sqlite-worker-recovery', runId: 'original-run' };
    const workers: ReturnType<typeof startWorker>[] = [];
    try {
      const first = startWorker(filename, 'first');
      workers.push(first);
      const ready = await Promise.race([
        once(first.process, 'message').then(([message]) => message),
        first.exited.then(() => {
          throw new Error(`First worker exited before its checkpoint: ${first.diagnostics()}`);
        }),
      ]);
      expect(ready).toEqual({ kind: 'checkpoint' });
      const current = await Effect.runPromise(storage.loadSource(ref));
      expect(current).toMatchObject({
        status: 'running',
        checkpoint: { state: { step: 'finish', value: 'persisted' } },
        runtime: { executionLease: { token: expect.any(String) } },
      });
      const snapshots: TaskSnapshot[] = [];
      const observation = Effect.runFork(
        storage.observeSnapshots!(ref).pipe(
          Stream.tap(snapshot => Effect.sync(() => snapshots.push(snapshot))),
          Stream.takeUntil(snapshot => snapshot.status === 'completed'),
          Stream.runDrain,
        ),
      );
      try {
        await vi.waitFor(() => expect(snapshots[0]).toMatchObject({ ...ref, status: 'running' }));
        expect(
          await Effect.runPromise(
            storage.updateIfStatus!(
              ref,
              'running',
              { status: 'failed' },
              {
                runtime: (await Effect.runPromise(storage.loadSource(ref))).runtime,
                leaseState: 'available',
              },
            ),
          ),
        ).toBeUndefined();
        expect(first.process.kill('SIGKILL')).toBe(true);
        expect(await first.exited).toEqual([null, 'SIGKILL']);

        const replacement = startWorker(filename, 'replacement');
        workers.push(replacement);
        const exit = await replacement.exited;
        expect(exit, replacement.diagnostics()).toEqual([0, null]);
        await Effect.runPromise(Fiber.join(observation).pipe(Effect.timeout('3 seconds')));
        expect(snapshots.at(-1)).toMatchObject({
          ...ref,
          status: 'completed',
          result: 'persisted',
        });
        expect(await Effect.runPromise(storage.listRecent())).toHaveLength(1);
      } finally {
        await Effect.runPromise(Fiber.interrupt(observation));
      }
    } finally {
      for (const worker of workers) {
        worker.process.kill('SIGKILL');
        await worker.exited;
      }
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  25_000,
);

it.skipIf(!sqlite)(
  'delivers an Event accepted while the SQLite worker is offline and resumes the original Task',
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-event-worker-'));
    const filename = join(directory, 'runtime.sqlite');
    const database = new sqlite!.DatabaseSync(filename);
    database.exec('PRAGMA busy_timeout = 5000');
    const storage = createSqliteTaskStorage({ database });
    const ref = { taskId: 'LangGraph.sqlite-event-recovery', runId: 'original-run' };
    const workers: ReturnType<typeof startWorker>[] = [];
    try {
      const first = startWorker(filename, 'event-first');
      workers.push(first);
      await expect(
        Promise.race([
          once(first.process, 'message').then(([message]) => message),
          first.exited.then(() => {
            throw new Error(`First worker exited before parking: ${first.diagnostics()}`);
          }),
        ]),
      ).resolves.toEqual({ kind: 'event-wait' });
      const parked = await Effect.runPromise(storage.loadSource(ref));
      expect(parked).toMatchObject({
        ...ref,
        status: 'waiting',
        checkpoint: { eventWait: { eventId: 'SQLiteWorkerReady' } },
      });
      const subscriptionId = taskEventWaitSubscriptionId(ref, parked.checkpoint!.eventWait!.id);
      expect(first.process.kill('SIGKILL')).toBe(true);
      expect(await first.exited).toEqual([null, 'SIGKILL']);

      const publisher = new sqlite!.DatabaseSync(filename);
      let occurrenceId: string;
      try {
        const events = createSqliteEventRuntime({ database: publisher });
        const publish = (correlationRef: string) =>
          events.accept({
            kind: 'event-emission',
            eventId: 'SQLiteWorkerReady',
            eventVersion: 1,
            payload: { ref: correlationRef },
            correlation: { ref: correlationRef, scope: { a: 1, b: 2 } },
          });
        await publish('another-run');
        occurrenceId = (await publish(ref.runId)).occurrenceId;
      } finally {
        publisher.close();
      }
      expect(await Effect.runPromise(storage.getSnapshot(ref))).toMatchObject({
        status: 'waiting',
      });
      const replacement = startWorker(filename, 'event-replacement');
      workers.push(replacement);
      const exit = await replacement.exited;
      expect(exit, replacement.diagnostics()).toEqual([0, null]);
      expect(await Effect.runPromise(storage.getSnapshot(ref))).toMatchObject({
        ...ref,
        status: 'completed',
        result: occurrenceId,
      });
      expect(await Effect.runPromise(storage.listRecent())).toHaveLength(1);
      const events = createSqliteEventRuntime({ database });
      await expect(
        events.deliveryInspection!.inspect(subscriptionId, { limit: 10 }),
      ).resolves.toEqual([
        expect.objectContaining({ occurrenceId, state: 'acknowledged', attempt: 1 }),
      ]);
    } finally {
      for (const worker of workers) {
        worker.process.kill('SIGKILL');
        await worker.exited;
      }
      database.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  25_000,
);
