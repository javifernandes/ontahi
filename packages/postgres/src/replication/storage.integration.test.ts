import { createReplicatedCollectionAcceptanceRunner } from '@ontahi/core';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import { expect, it } from 'vitest';

import { createPostgresReplicatedCollectionStorage } from './storage.js';

it('retains the PostgreSQL row version on replay and persists a frontier-only advance', async () => {
  const container = await new PostgreSqlContainer('postgres:17-alpine').start();
  const pool = new Pool({ connectionString: container.getConnectionUri() });

  try {
    await pool.query(`
      CREATE TABLE ontahi_replicated_collections (
        collection_id text PRIMARY KEY, revision bigint NOT NULL, snapshot jsonb NOT NULL
      )
    `);
    const storage = createPostgresReplicatedCollectionStorage<{ title: string }, string>({ pool });
    let frontier = 'provider:1';
    const runner = createReplicatedCollectionAcceptanceRunner(
      {
        observe: async (_, mode) => ({
          targetFrontier: frontier,
          changes: [{ kind: 'put', id: 'one', record: { title: 'First' } }],
          fetched: 1,
          diagnostics: [],
          completeness: mode === 'bootstrap' ? 'complete' : 'candidate',
        }),
      },
      { storage },
    );
    const readRow = async () =>
      (
        await pool.query(
          'SELECT xmin::text AS row_version, revision, snapshot FROM ontahi_replicated_collections',
        )
      ).rows[0];

    await expect(runner.run('bootstrap')).resolves.toMatchObject({ status: 'accepted' });
    const before = await readRow();
    await expect(runner.run('incremental')).resolves.toMatchObject({
      status: 'accepted',
      metrics: { changed: 0, reused: 1 },
    });
    expect(await readRow()).toEqual(before);

    frontier = 'provider:2';
    await expect(runner.run('incremental')).resolves.toMatchObject({
      status: 'accepted',
      metrics: { changed: 0, reused: 1 },
    });
    const after = await readRow();
    expect(after).toMatchObject({
      revision: '2',
      snapshot: { frontier, records: before.snapshot.records },
    });
    expect(after.row_version).not.toBe(before.row_version);
  } finally {
    await pool.end();
    await container.stop();
  }
});
