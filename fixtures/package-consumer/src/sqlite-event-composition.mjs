import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { entity, field, graphSchema, mutateEntity, query } from '@ontahi/core';
import { createEventApplication, defineEvent } from '@ontahi/core/runtime/server';
import {
  createInProcessTaskRuntime,
  defineTask,
  defineTaskExecution,
  startTask,
  taskEventWaitSubscriptionId,
} from '@ontahi/core/runtime/server/tasks';
import { createSqliteDataGraphRuntime, sqliteMapping } from '@ontahi/sqlite/data-graph';
import { createSqliteEventRuntime } from '@ontahi/sqlite/events';
import { createSqliteTaskStorage } from '@ontahi/sqlite/tasks';
import { Effect } from 'effect';

const sqlite = process.getBuiltinModule('node:sqlite');
const run = Effect.runPromise;
const ref = { taskId: 'notes.finalize', runId: 'original-run' };
const noteId = 'note-1';
const waitId = 'approval';
const Note = entity('Note', { id: field.id(), text: field.string() });
const mapping = sqliteMapping({
  entity: Note,
  table: 'notes',
  columns: { id: 'id', text: 'text' },
});
const approval = defineEvent({
  id: 'NoteApproved',
  version: 1,
  description: 'The note can be finalized.',
  payload: graphSchema.object({ noteId: graphSchema.string() }),
});
const waitFor = async (read, predicate) => {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const value = await read();
    if (predicate(value)) return value;
    assert.ok(
      Date.now() < deadline,
      `Timed out waiting for SQLite state: ${JSON.stringify(value)}`,
    );
    await delay(25);
  }
};

const runPhase = async (phase, filename, expectedOccurrenceId) => {
  const connections = [];
  const connect = () => {
    const database = new sqlite.DatabaseSync(filename);
    connections.push(database);
    database.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON');
    return database;
  };
  try {
    if (phase === 'publish') {
      const events = createSqliteEventRuntime({ database: connect() });
      const { api } = createEventApplication({ runtime: events, declarations: [approval] });
      const occurrence = await api.ingest(approval, {
        payload: { noteId },
        correlation: { noteId },
        ingress: { provider: 'test', receivedAt: new Date().toISOString() },
      });
      console.log(occurrence.occurrenceId);
      return;
    }

    const graphConnection = connect();
    if (phase === 'park')
      graphConnection.exec('CREATE TABLE notes (id TEXT PRIMARY KEY, text TEXT NOT NULL)');
    const graph = createSqliteDataGraphRuntime({ database: graphConnection, mappings: [mapping] });
    const storage = createSqliteTaskStorage({ database: connect() });
    const events = createSqliteEventRuntime({ database: connect() });
    const readNotes = () =>
      run(
        graph.run(
          query(Note).orderBy(note => note.id.asc()),
          undefined,
        ),
      );
    const subscriptionId = taskEventWaitSubscriptionId(ref, waitId);
    const inspect = () => events.deliveryInspection.inspect(subscriptionId, { limit: 10 });
    const snapshot = () => run(storage.getSnapshot(ref));
    const runtime = createInProcessTaskRuntime({
      storage,
      events: { runtime: events, declarations: [approval] },
    });
    const task = defineTask({
      id: ref.taskId,
      execution: defineTaskExecution({
        initial: () => ({ step: 'approve', noteId }),
        steps: {
          approve: {
            run: ({ state, event }) =>
              Effect.gen(function* () {
                if (!event)
                  return {
                    kind: 'event',
                    state,
                    event: {
                      id: waitId,
                      declaration: approval,
                      correlation: { noteId: state.noteId },
                    },
                  };
                assert.equal(event.payload.noteId, state.noteId);
                assert.deepEqual(yield* Effect.promise(readNotes), [{ id: noteId, text: 'Draft' }]);
                yield* graph.runEntityMutationCommand(
                  mutateEntity(Note).create({ id: 'note-2', text: 'Approved' }),
                );
                return { kind: 'complete', result: event.occurrenceId };
              }),
          },
        },
      }),
      run: () => Effect.dieMessage('Expected checkpointed execution.'),
    });

    if (phase === 'park') {
      await run(
        graph.runEntityMutationCommand(mutateEntity(Note).create({ id: noteId, text: 'Draft' })),
      );
      await run(startTask(runtime, task, {}, { runId: ref.runId }));
      const parked = await waitFor(snapshot, value => value.status === 'waiting');
      assert.equal(parked.waitingOn.id, waitId);
      process.send({ status: 'waiting', runId: parked.runId });
      await delay(12_000);
      throw new Error('The first worker should have been killed.');
    }

    if (phase === 'resume') {
      assert.equal((await snapshot()).status, 'waiting');
      assert.deepEqual(await readNotes(), [{ id: noteId, text: 'Draft' }]);
      runtime.register(task);
      await run(runtime.getSnapshot(ref));
      await waitFor(snapshot, value => value.status === 'completed');
      await waitFor(inspect, records => records[0]?.state === 'acknowledged');
      return;
    }

    assert.equal(phase, 'verify');
    const completed = await snapshot();
    assert.equal(completed.runId, ref.runId);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.result, expectedOccurrenceId);
    assert.deepEqual(await readNotes(), [
      { id: noteId, text: 'Draft' },
      { id: 'note-2', text: 'Approved' },
    ]);
    assert.deepEqual(
      (await inspect()).map(({ occurrenceId, state, attempt }) => ({
        occurrenceId,
        state,
        attempt,
      })),
      [{ occurrenceId: expectedOccurrenceId, state: 'acknowledged', attempt: 1 }],
    );
  } finally {
    for (const connection of connections.reverse()) connection.close();
  }
};

const [phase, filename, occurrenceId] = process.argv.slice(2);
if (!sqlite) {
  console.log(
    `SKIP SQLite Event composition proof: node:sqlite is unavailable on Node ${process.version}.`,
  );
} else if (phase) {
  await runPhase(phase, filename, occurrenceId);
} else {
  const directory = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-event-composition-'));
  const file = join(directory, 'app.sqlite');
  const script = fileURLToPath(import.meta.url);
  let worker;
  let exited;
  try {
    worker = fork(script, ['park', file], { execArgv: [] });
    exited = once(worker, 'exit');
    const [parked] = await Promise.race([
      once(worker, 'message'),
      exited.then(() => {
        throw new Error('First worker exited before parking.');
      }),
    ]);
    assert.deepEqual(parked, { status: 'waiting', runId: ref.runId });
    assert.ok(worker.kill('SIGKILL'));
    assert.deepEqual(await exited, [null, 'SIGKILL']);
    const child = (next, ...args) =>
      promisify(execFile)(process.execPath, [script, next, file, ...args], { timeout: 15_000 });
    const published = (await child('publish')).stdout.trim();
    assert.ok(published);
    await child('resume');
    await child('verify', published);
    console.log(
      'SQLite composition verified persisted graph data, retained Event delivery, and Task recovery.',
    );
  } finally {
    if (worker) {
      if (worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  }
}
