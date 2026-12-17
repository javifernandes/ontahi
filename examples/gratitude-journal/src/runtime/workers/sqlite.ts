/// <reference lib="webworker" />

import { serveDedicatedWorker } from '@ontahi/runtime-browser';

import { openOpfsJournalGraph } from '../../storage/sqlite.js';
import { createJournalHost } from '../host.js';

serveDedicatedWorker(self as unknown as DedicatedWorkerGlobalScope, async () => {
  const host = await createJournalHost(await openOpfsJournalGraph());
  return host.dispatch;
});
