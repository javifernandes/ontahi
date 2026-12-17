/// <reference lib="webworker" />

import { serveDedicatedWorker } from '@ontahi/runtime-browser';

import { openOpfsJournalGraph } from '../../storage/sqlite.js';
import { createJournalHost } from '../host.js';

serveDedicatedWorker(self as unknown as DedicatedWorkerGlobalScope, async () => {
  const host = await createJournalHost({
    graphRuntime: await openOpfsJournalGraph(),
    kind: 'sqlite',
  });
  return host.dispatch;
});
