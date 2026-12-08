import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  createEntityRef,
  entity,
  field,
  graphSchema,
  mapEntity,
  mapRelation,
  mutateEntity,
  query,
} from '@ontahi/core';
import { assistant } from '@ontahi/core/runtime/server';
import {
  createInProcessTaskRuntime,
  defineTask,
  getTaskSnapshot,
  respondToTaskInteraction,
  startTask,
} from '@ontahi/core/runtime/server/tasks';
import { createSqliteDataGraphRuntime, sqliteMapping } from '@ontahi/sqlite/data-graph';
import { createSqliteTaskStorage } from '@ontahi/sqlite/tasks';
import { Effect, Schedule } from 'effect';

const sqlite = process.getBuiltinModule('node:sqlite');
const run = Effect.runPromise;
const execute = promisify(execFile);
const ref = { taskId: 'Conversation.send', runId: 'turn-1' };
const actor = { kind: 'system' };
const answer = 'Pepita';
const prompt = '¿Cómo se llama la clase?';
const conversationId = 'exercise-1';

const ConversationBase = entity('Conversation', { id: field.id(), activeRunId: field.string() });
const Message = entity('Message', {
  id: field.id(),
  conversation: field.ref(ConversationBase),
  position: field.number(),
  text: field.string(),
});
const Conversation = ConversationBase.hasMany('messages', Message, {
  via: 'conversation',
  ordered: true,
});
const conversation = createEntityRef(Conversation, { id: conversationId });
mapEntity(Conversation).toTable('conversations', { activeRunId: 'active_run_id' });
mapEntity(Message).toTable('messages', { conversation: 'conversation_id' });
mapRelation(Conversation, 'messages', {
  type: 'one-to-many',
  from: 'conversations.id',
  to: 'messages.conversation_id',
  orderBy: 'messages.position',
});
const mappings = [
  sqliteMapping({
    entity: Conversation,
    table: 'conversations',
    columns: { id: 'id', activeRunId: 'active_run_id' },
  }),
  sqliteMapping({
    entity: Message,
    table: 'messages',
    columns: { id: 'id', conversation: 'conversation_id', position: 'position', text: 'text' },
  }),
];
const history = query(Conversation)
  .where(row => row.id.eq(conversationId))
  .include(row => ({
    messages: row.messages
      .orderBy(message => message.position)
      .select(message => ({ position: message.position, text: message.text })),
  }));
const initialMessages = [
  { position: 1, text: 'Creá una clase nueva' },
  { position: 2, text: prompt },
];

const runPhase = async (phase, directory) => {
  const filename = join(directory, 'app.sqlite');
  const graphConnection = new sqlite.DatabaseSync(filename);
  const taskConnection = new sqlite.DatabaseSync(filename);
  try {
    graphConnection.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON');
    taskConnection.exec('PRAGMA busy_timeout = 5000');
    const graph = createSqliteDataGraphRuntime({ database: graphConnection, mappings });
    const runtime = createInProcessTaskRuntime({
      storage: createSqliteTaskStorage({ database: taskConnection }),
    });
    const addMessage = (position, text) =>
      mutateEntity(Message).create({
        id: `message-${position}`,
        conversation,
        position,
        text,
      });
    const question = assistant.input({
      name: 'ask_name',
      description: 'Ask a participant for the class name.',
      arguments: graphSchema.object({ question: graphSchema.nonEmptyString() }),
      prompt: ({ question }) => question,
    });
    const task = defineTask({
      id: ref.taskId,
      execution: assistant.turn({
        input: question,
        start: ({ context }) =>
          Effect.gen(function* () {
            assert.equal(context.runId, ref.runId);
            yield* Effect.promise(() =>
              appendFile(join(directory, 'engine-starts.txt'), 'start\n'),
            );
            yield* context.progress({
              phase: 'responding',
              message: 'Starting the controlled turn',
            });
            return {
              kind: 'input',
              request: {
                kind: 'tool',
                id: 'name',
                replyTo: 'controlled-engine-call',
                name: question.tool.name,
                arguments: { question: prompt },
              },
            };
          }),
        resume: ({ reply, context }) =>
          Effect.gen(function* () {
            assert.equal(context.runId, ref.runId);
            assert.deepEqual(reply, {
              interactionId: 'name',
              replyTo: 'controlled-engine-call',
              value: answer,
            });
            yield* Effect.promise(() =>
              appendFile(join(directory, 'completions.txt'), `${reply.value}\n`),
            );
            yield* graph.runEntityMutationCommand(addMessage(3, reply.value));
            yield* context.progress({
              phase: 'finished',
              message: 'Delivered to the original engine call',
            });
            return { kind: 'complete', result: reply.value };
          }),
      }),
      run: () => Effect.dieMessage('Expected checkpointed execution'),
    });

    const snapshot = () => run(getTaskSnapshot(runtime, ref));
    const waitFor = status =>
      run(
        Effect.promise(snapshot).pipe(
          Effect.repeat({
            schedule: Schedule.intersect(Schedule.spaced(20), Schedule.recurs(250)),
            until: result => result?.status === status,
          }),
        ),
      );
    const assertHistory = async messages => {
      const saved = await run(graph.get(history, undefined));
      assert.equal(saved?.activeRunId, ref.runId);
      assert.deepEqual(saved.messages, messages);
    };
    const respond = () =>
      run(
        respondToTaskInteraction(runtime, ref, { interactionId: 'name', value: answer }, { actor }),
      );

    if (phase === 'ask') {
      graphConnection.exec(`
        CREATE TABLE conversations (id TEXT PRIMARY KEY, active_run_id TEXT NOT NULL);
        CREATE TABLE messages (
          id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
          position INTEGER NOT NULL, text TEXT NOT NULL, UNIQUE (conversation_id, position)
        );
      `);
      await run(
        graph.transaction(tx =>
          Effect.gen(function* () {
            yield* tx.runEntityMutationCommand(
              mutateEntity(Conversation).create({ id: conversationId, activeRunId: ref.runId }),
            );
            // Insert the question first to make the order assertion independent of insertion order.
            yield* tx.runEntityMutationCommand(addMessage(2, prompt));
            yield* tx.runEntityMutationCommand(addMessage(1, initialMessages[0].text));
          }),
        ),
      );
      await run(
        startTask(runtime, task, {}, { runId: ref.runId, trigger: { cause: 'system', actor } }),
      );
      await waitFor('waiting');
      assert.equal((await snapshot()).status, 'waiting');
      return;
    }

    runtime.register(task);
    if (phase === 'inspect') {
      await assertHistory(initialMessages);
      const pending = await snapshot();
      assert.equal(pending.status, 'waiting');
      assert.equal(pending.runId, ref.runId);
      assert.equal(pending.interaction?.id, 'name');
      assert.equal(pending.interaction?.prompt, prompt);
    } else if (phase === 'answer') {
      await assert.rejects(
        run(
          respondToTaskInteraction(
            runtime,
            ref,
            { interactionId: 'name', value: answer },
            { actor: { kind: 'user', id: 'other' } },
          ),
        ),
      );
      await assert.rejects(
        run(
          respondToTaskInteraction(
            runtime,
            ref,
            { interactionId: 'stale', value: answer },
            { actor },
          ),
        ),
      );
      const responses = await Promise.allSettled([respond(), respond()]);
      assert.ok(responses.some(response => response.status === 'fulfilled'));
      await waitFor('completed');
      assert.equal((await snapshot()).result, answer);
    } else {
      assert.equal(phase, 'verify');
      await assertHistory([...initialMessages, { position: 3, text: answer }]);
      const completed = await snapshot();
      assert.equal(completed.runId, ref.runId);
      assert.equal(completed.status, 'completed');
      assert.equal(completed.result, answer);
      await assert.rejects(respond);
    }
  } finally {
    taskConnection.close();
    graphConnection.close();
  }
};

const [phase, directory] = process.argv.slice(2);
if (sqlite && phase) {
  await runPhase(phase, directory);
} else if (sqlite) {
  const root = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-local-restart-'));
  try {
    const child = phase =>
      execute(process.execPath, [fileURLToPath(import.meta.url), phase, root], { timeout: 15_000 });
    await child('ask');
    await child('inspect');
    await child('answer');
    await child('verify');
    assert.equal(await readFile(join(root, 'engine-starts.txt'), 'utf8'), 'start\n');
    assert.equal(await readFile(join(root, 'completions.txt'), 'utf8'), `${answer}\n`);
    console.log('SQLite restart verified ordered messages, a waiting task, and one continuation.');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
} else {
  console.log(
    `SKIP SQLite local restart proof: node:sqlite is unavailable on Node ${process.version}.`,
  );
}
