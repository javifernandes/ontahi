export { runBrowserEffect } from '@ontahi/core/runtime/browser';
export {
  createBrowserApplication,
  createBrowserApplicationHost,
  createBrowserOperationClient,
} from './application/application.js';
export { connectMessagePort, serveMessagePort } from './transport/message-port.js';
export { createIndexedDbPersistence } from './storage/indexed-db.js';
export { createLocalStoragePersistence } from './storage/local-storage.js';
export type {
  BrowserEntityRegistration,
  BrowserPersistence,
  StoragePlacement,
} from './storage/contracts.js';
