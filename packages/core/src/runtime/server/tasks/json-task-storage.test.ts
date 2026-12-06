import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { it } from 'vitest';

import { verifyTaskStorageConformance } from './conformance.js';
import { createJsonTaskStorage } from './json-task-storage.test-support.js';
import { verifyTaskStorageRestart } from './task-storage-restart.test-support.js';

it.skipIf(Boolean(process.env.ONTAHI_TASK_RESTART_PHASE))(
  'passes Task Storage conformance with fresh JSON adapters',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'ontahi-json-conformance-'));
    try {
      await verifyTaskStorageConformance({
        createStorage: () => createJsonTaskStorage(join(root, 'runs.json')),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

verifyTaskStorageRestart(import.meta.url, root => createJsonTaskStorage(join(root, 'runs.json')));
