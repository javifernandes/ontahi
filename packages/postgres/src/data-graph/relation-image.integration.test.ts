import { Selection, entity, field } from '@ontahi/core';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Effect } from 'effect';
import { Pool } from 'pg';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';

import { relationImageReadConformance } from '../../../sql/src/data-graph/relation-image-conformance.test-support.js';
import { contextualGraph } from '../../../sql/src/data-graph/relation-image.test-support.js';

import { postgresMapping } from './mapping.js';
import { createPostgresDataGraphRuntime } from './runtime.js';
import { createPostgresDataGraphStorage } from './storage.js';

describe('PostgreSQL contextual Selection execution', () => {
  let container: StartedPostgreSqlContainer;
  let pool: Pool;
  const graph = contextualGraph();
  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:17-alpine').start();
    pool = new Pool({ connectionString: container.getConnectionUri() });
    await pool.query(`CREATE TABLE image_books (book_id text PRIMARY KEY, is_visible boolean);
      CREATE TABLE image_nodes (node_id text PRIMARY KEY, book_id text, parent_id text, node_type text);
      CREATE TABLE image_tags (tag_id text PRIMARY KEY, tag_name text);
      CREATE TABLE image_book_tags (book_id text, tag_id text);`);
    for (const row of graph.dataset.ImageBook)
      await pool.query('INSERT INTO image_books VALUES ($1,$2)', [row.id, row.visible]);
    for (const row of graph.dataset.ImageNode)
      await pool.query('INSERT INTO image_nodes VALUES ($1,$2,$3,$4)', [
        row.id,
        row.bookId,
        row.parentId,
        row.type,
      ]);
    for (const row of graph.dataset.ImageTag)
      await pool.query('INSERT INTO image_tags VALUES ($1,$2)', [row.id, row.name]);
    for (const edge of graph.bookTags)
      await pool.query('INSERT INTO image_book_tags VALUES ($1,$2)', [...edge]);
  }, 60_000);
  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  });

  relationImageReadConformance({
    graph,
    createStorage: () => createPostgresDataGraphStorage({ pool, mappings: graph.mappings }),
    watchStatements: () => vi.spyOn(pool, 'query'),
  });

  it('evaluates membership again on each execution', async () => {
    const runtime = createPostgresDataGraphRuntime({ pool, mappings: graph.mappings });
    const read = graph.chapters.toQuery();
    await pool.query("UPDATE image_books SET is_visible = false WHERE book_id = 'b1'");
    try {
      expect(await Effect.runPromise(runtime.run(read, undefined))).toEqual([]);
    } finally {
      await pool.query("UPDATE image_books SET is_visible = true WHERE book_id = 'b1'");
    }
  });
  it('keeps composite target identities intact on direct joins', async () => {
    const Asset = entity('ImageAsset', { bookId: field.string(), slug: field.string() })
      .locators({ identity: ['bookId', 'slug'] })
      .identity('identity');
    const Books = graph.Book.hasMany('assets', Asset, { via: 'bookId' });
    const mapping = postgresMapping({
      entity: Asset,
      table: 'image_assets',
      columns: { bookId: 'book_id', slug: 'slug' },
    });
    await pool.query(
      "CREATE TABLE image_assets (book_id text, slug text, PRIMARY KEY (book_id, slug)); INSERT INTO image_assets VALUES ('b1','same'), ('b2','same')",
    );
    const runtime = createPostgresDataGraphRuntime({
      pool,
      mappings: [...graph.mappings, mapping],
    });
    expect(
      await Effect.runPromise(
        runtime.run(
          Selection.all(Books)
            .through('assets')
            .toQuery()
            .orderBy(a => a.bookId.asc()),
          undefined,
        ),
      ),
    ).toEqual([
      { bookId: 'b1', slug: 'same' },
      { bookId: 'b2', slug: 'same' },
    ]);
  });
});
