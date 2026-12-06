import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { verifyTaskStorageConformance } from '@ontahi/core/runtime/server/tasks';
import { createSqliteTaskStorage } from '@ontahi/sqlite/tasks';
import { Effect } from 'effect';

const sqlite = process.getBuiltinModule('node:sqlite');
const ref = { taskId: 'sqlite-smoke', runId: 'cross-process' };
const claim = 'answer-once';

const openStorage = filename => {
  const database = new sqlite.DatabaseSync(filename);
  database.exec('PRAGMA busy_timeout = 5000');
  return { database, storage: createSqliteTaskStorage({ database }) };
};

if (sqlite && process.argv[2]) {
  const { database, storage } = openStorage(process.argv[2]);
  try {
    const result = await Effect.runPromise(
      storage.claimInteraction(ref, claim, {
        version: 1,
        state: { step: 'finish' },
        response: { interactionId: claim, value: 'Pepita' },
      }),
    );
    console.log(result ? 'claimed' : 'already claimed');
  } finally {
    database.close();
  }
} else if (sqlite) {
  const directory = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-consumer-'));
  const filename = join(directory, 'tasks.sqlite');
  const { database, storage } = openStorage(filename);
  try {
    await verifyTaskStorageConformance({
      createStorage: () => createSqliteTaskStorage({ database }),
    });
    await Effect.runPromise(storage.create(ref));
    await Effect.runPromise(
      storage.update(ref, {
        status: 'waiting',
        checkpoint: {
          version: 1,
          state: { step: 'ask' },
          interaction: {
            id: claim,
            kind: 'input',
            prompt: '¿Cómo se llama?',
            input: { type: 'string' },
            createdAt: new Date().toISOString(),
          },
        },
      }),
    );
    const execute = promisify(execFile);
    const compete = () =>
      execute(process.execPath, [fileURLToPath(import.meta.url), filename], {
        timeout: 10_000,
      });
    const results = await Promise.all([compete(), compete()]);
    assert.deepEqual(results.map(({ stdout }) => stdout.trim()).sort(), [
      'already claimed',
      'claimed',
    ]);
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
}
