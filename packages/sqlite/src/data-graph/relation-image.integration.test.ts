import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, vi } from 'vitest';

import { relationImageReadConformance } from '../../../sql/src/data-graph/relation-image-conformance.test-support.js';
import { contextualGraph } from '../../../sql/src/data-graph/relation-image.test-support.js';

import { createSqliteDataGraphStorage, type SqliteDataGraphDatabase } from './index.js';

type Database = SqliteDataGraphDatabase & { close(): void };
const sqlite = process.getBuiltinModule('node:sqlite') as
  | { DatabaseSync: new (filename: string) => Database }
  | undefined;

describe.skipIf(!sqlite)('SQLite contextual Selection execution', () => {
  const graph = contextualGraph();
  let directory: string | undefined;
  let database: Database;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ontahi-sqlite-relation-image-'));
    database = new sqlite!.DatabaseSync(join(directory, 'graph.sqlite'));
    database.exec(`
      CREATE TABLE image_books (book_id TEXT PRIMARY KEY, is_visible INTEGER NOT NULL);
      CREATE TABLE image_nodes (node_id TEXT PRIMARY KEY, book_id TEXT, parent_id TEXT, node_type TEXT);
      CREATE TABLE image_tags (tag_id TEXT PRIMARY KEY, tag_name TEXT);
      CREATE TABLE image_book_tags (book_id TEXT, tag_id TEXT, PRIMARY KEY (book_id, tag_id));
    `);
    const insertBook = database.prepare('INSERT INTO image_books VALUES (?, ?)');
    for (const { id, visible } of graph.dataset.ImageBook) insertBook.run(id, Number(visible));
    const insertNode = database.prepare('INSERT INTO image_nodes VALUES (?, ?, ?, ?)');
    for (const { id, bookId, parentId, type } of graph.dataset.ImageNode)
      insertNode.run(id, bookId, parentId, type);
    const insertTag = database.prepare('INSERT INTO image_tags VALUES (?, ?)');
    for (const { id, name } of graph.dataset.ImageTag) insertTag.run(id, name);
    const insertEdge = database.prepare('INSERT INTO image_book_tags VALUES (?, ?)');
    for (const edge of graph.bookTags) insertEdge.run(...edge);
  });

  afterAll(async () => {
    try {
      database?.close();
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  });

  relationImageReadConformance({
    graph,
    createStorage: () => createSqliteDataGraphStorage({ database, mappings: graph.mappings }),
    watchStatements: () => vi.spyOn(database, 'prepare'),
  });
});
