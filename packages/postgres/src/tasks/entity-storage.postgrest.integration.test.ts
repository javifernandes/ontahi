import { randomUUID } from 'node:crypto';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';
import { GenericContainer, Network, Wait } from 'testcontainers';
import { expect, it } from 'vitest';

import { verifyEntityTaskRetainedEvent } from '../../../sql/src/tasks/entity-storage-waits.test-support.js';

import { failPostgresEventConsumption } from './entity-event-fault.test-support.js';

import { createPostgresEntityTasks } from './index.js';

it('commits Entity checkpoints with retained Events privately alongside PostgREST', async () => {
  const network = await new Network().start();
  try {
    const database = await new PostgreSqlContainer('postgres:17-alpine')
      .withPassword(randomUUID())
      .withNetwork(network)
      .withNetworkAliases('database')
      .start();
    try {
      const workerPassword = randomUUID();
      const restPassword = randomUUID();
      const administrator = new Pool({ connectionString: database.getConnectionUri() });
      try {
        await administrator.query(`
          CREATE ROLE entity_task_worker LOGIN PASSWORD '${workerPassword}';
          CREATE SCHEMA ontahi_runtime AUTHORIZATION entity_task_worker;
          CREATE ROLE api_reader NOLOGIN;
          CREATE ROLE api_authenticator LOGIN NOINHERIT PASSWORD '${restPassword}';
          GRANT api_reader TO api_authenticator;
          CREATE TABLE public.journal_entries (id text PRIMARY KEY);
          INSERT INTO public.journal_entries VALUES ('visible-entry'), ('private-entry');
          ALTER TABLE public.journal_entries ENABLE ROW LEVEL SECURITY;
          CREATE POLICY visible_entries ON public.journal_entries FOR SELECT TO api_reader
            USING (id = 'visible-entry');
          GRANT SELECT ON public.journal_entries TO api_reader;
        `);
      } finally {
        await administrator.end();
      }

      const rest = await new GenericContainer('postgrest/postgrest:v13.0.0')
        .withNetwork(network)
        .withEnvironment({
          PGRST_DB_URI: `postgres://api_authenticator:${restPassword}@database:5432/${database.getDatabase()}`,
          PGRST_DB_SCHEMAS: 'public',
          PGRST_DB_ANON_ROLE: 'api_reader',
        })
        .withExposedPorts(3000)
        .withWaitStrategy(Wait.forHttp('/', 3000))
        .start();
      try {
        const workerUri = new URL(database.getConnectionUri());
        workerUri.username = 'entity_task_worker';
        workerUri.password = workerPassword;
        const pools: Pool[] = [];
        const disconnected: Promise<void>[] = [];
        const open = () => {
          const pool = new Pool({
            connectionString: workerUri.toString(),
            options: '-c search_path=ontahi_runtime',
            max: 2,
          });
          pool.on('connect', client =>
            disconnected.push(new Promise(resolve => client.once('end', resolve))),
          );
          pools.push(pool);
          return pool;
        };
        try {
          const faultPool = open();
          await verifyEntityTaskRetainedEvent(
            options =>
              createPostgresEntityTasks({ pool: open(), retainedEvents: true, ...options }),
            () => failPostgresEventConsumption(faultPool),
          );

          const api = `http://${rest.getHost()}:${rest.getMappedPort(3000)}`;
          const entries = await fetch(`${api}/journal_entries?select=id`);
          expect(entries.ok).toBe(true);
          expect(await entries.json()).toEqual([{ id: 'visible-entry' }]);

          const internal = await fetch(`${api}/ontahi_task_executions?select=id`, {
            headers: { 'Accept-Profile': 'ontahi_runtime' },
          });
          expect(internal.status).toBe(406);
          expect(await internal.json()).toMatchObject({ code: 'PGRST106' });
          expect(
            (
              await faultPool.query(
                "SELECT has_schema_privilege('api_reader', 'ontahi_runtime', 'USAGE') AS can_access",
              )
            ).rows,
          ).toEqual([{ can_access: false }]);
        } finally {
          await Promise.all(pools.map(pool => pool.end()));
          await Promise.all(disconnected);
        }
      } finally {
        await rest.stop();
      }
    } finally {
      await database.stop();
    }
  } finally {
    await network.stop();
  }
}, 180_000);
