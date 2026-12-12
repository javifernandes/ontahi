/// <reference lib="webworker" />

import { serveMessagePort } from '@ontahi/runtime-browser';
import { sqliteDatabaseFromWasm } from '@ontahi/sqlite/data-graph';
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

import { createJournalHost } from './journal-host.js';
import { createSqliteJournalGraph } from './sqlite-runtime.js';

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.addEventListener(
  'message',
  async ({ ports: [port] }) => {
    if (!port) return;
    try {
      const sqlite = await sqlite3InitModule();
      const pool = await sqlite.installOpfsSAHPoolVfs({
        directory: '.ontahi-gratitude-journal',
        preserveOnInitFailure: true,
      });
      const database = new pool.OpfsSAHPoolDb('/journal.sqlite3');
      const graphRuntime = createSqliteJournalGraph(sqliteDatabaseFromWasm(database));
      const host = await createJournalHost(graphRuntime);
      serveMessagePort(port, host.dispatch);
      scope.postMessage({ kind: 'ready' });
    } catch (error) {
      port.close();
      scope.postMessage({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not open SQLite OPFS.',
      });
    }
  },
  { once: true },
);
