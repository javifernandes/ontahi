export { runBrowserEffect } from '@ontahi/core/runtime/browser';
export {
  createBrowserApplication,
  createBrowserApplicationHost,
  createBrowserOperationClient,
} from './application/application.js';
export { connectMessagePort, serveMessagePort } from './transport/message-port.js';
export { createIndexedDbStorage } from './storage/indexed-db.js';
export { createLocalStorage } from './storage/local-storage.js';
export type {
  BrowserEntityRegistration,
  BrowserSnapshotStorage,
  BrowserGraphSnapshot,
  StoragePlacement,
} from './storage/contracts.js';
export { connectDedicatedWorker, serveDedicatedWorker } from './transport/dedicated-worker.js';
export {
  connectSharedWorkerRuntime,
  createSharedWorkerRuntimeRelay,
} from './transport/shared-worker.js';

export { createIndexedDbTaskStorage } from './storage/indexed-db-tasks.js';
export { createBrowserCheckpointExecutor } from './tasks/checkpoint-executor.js';
export { createIndexedDbEntityTasks } from './tasks/indexed-db-entity-tasks.js';

export { retryIndexedDbGraphConflict } from './storage/indexed-db-entity-graph.js';

export { createBrowserEntityTaskWorker } from './tasks/entity-task-worker.js';
