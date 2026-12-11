export { runBrowserEffect } from '@ontahi/core/runtime/browser';
export {
  createBrowserApplication,
  createBrowserOperationClient,
} from './application/application.js';
export { createIndexedDbPersistence } from './storage/indexed-db.js';
export { createLocalStoragePersistence } from './storage/local-storage.js';
export type {
  BrowserEntityRegistration,
  BrowserPersistence,
  StoragePlacement,
} from './storage/contracts.js';
