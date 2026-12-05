import { randomUUID } from 'node:crypto';

import { entity, field, graphSchema } from '@ontahi/core';
import {
  defineDomainOperation,
  defineDomainOperationsForEntity,
  createOperationFailure,
  ResourceQuota,
  ServiceResourceQuotaExhaustedError,
  runServerDomainOperationRaw,
  withServiceResourceAttempt,
  withServiceResourceQuota,
} from '@ontahi/core/runtime/server';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Effect } from 'effect';
import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { createPostgresDataGraphStorage, postgresMapping } from './index.js';

describe('PostgreSQL derived variant publication', () => {
  it('guards publication against an edit made during the Operation and accepts a fresh retry', async () => {
    const externalConnectionUri = process.env.ONTAHI_POSTGRES_TEST_URL || undefined;
    const container = externalConnectionUri
      ? undefined
      : await new PostgreSqlContainer('postgres:17-alpine').start();
    const pool = new Pool({
      connectionString: externalConnectionUri ?? container?.getConnectionUri(),
    });

    const sourceTable = 'variant_source_' + randomUUID().replaceAll('-', '');
    try {
      const client = await pool.connect();
      try {
        await client.query(`
          CREATE TABLE ${sourceTable} (revision text NOT NULL, body text NOT NULL);
          CREATE TEMP TABLE variant_publication (source_revision text NOT NULL, body text NOT NULL);
          INSERT INTO ${sourceTable} VALUES ('en-1', 'Good morning');
          INSERT INTO variant_publication VALUES ('en-1', 'Buenos días');
        `);

        const Line = entity('TranslationProofLine', { id: field.id(), text: field.string() });
        let signalStarted!: () => void;
        const started = new Promise<void>(resolve => {
          signalStarted = resolve;
        });
        let finishFirstTranslation!: (text: string) => void;
        const firstTranslation = new Promise<string>(resolve => {
          finishFirstTranslation = resolve;
        });
        const translate = vi
          .fn<(text: string) => Promise<string>>()
          .mockImplementationOnce(() => {
            signalStarted();
            return firstTranslation;
          })
          .mockResolvedValueOnce('Buenas noches');

        const { translateToSpanish } = defineDomainOperationsForEntity(
          Line,
          {
            translateToSpanish: defineDomainOperation({
              input: graphSchema.object({ sourceRevision: field.string(), text: field.string() }),
              run: ({ sourceRevision, text }) =>
                Effect.promise(async () => ({
                  sourceRevision,
                  text: await translate(text),
                })),
            }),
          },
          { exposure: 'server-only', layer: 'tests.derived-variants' },
        );

        const refresh = async (afterLock?: () => Promise<void>) => {
          const source = await client.query<{ revision: string; body: string }>(
            `SELECT revision, body FROM ${sourceTable}`,
          );
          const original = source.rows[0]!;
          const result = await runServerDomainOperationRaw(translateToSpanish, {
            sourceRevision: original.revision,
            text: original.body,
          });
          if (!result.success || !result.data) throw new Error('Translation Operation failed');

          await client.query('BEGIN');
          try {
            // Lock the source revision until publication commits, so a concurrent edit
            // cannot advance it between the check and the write.
            const current = await client.query<{ revision: string }>(
              `SELECT revision FROM ${sourceTable} FOR UPDATE`,
            );
            if (current.rows[0]?.revision !== result.data.sourceRevision) {
              await client.query('ROLLBACK');
              return 'stale';
            }
            await afterLock?.();
            await client.query('UPDATE variant_publication SET source_revision = $1, body = $2', [
              result.data.sourceRevision,
              result.data.text,
            ]);
            await client.query('COMMIT');
            return 'published';
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          }
        };

        const pending = refresh();
        await Promise.race([started, pending]);
        await client.query(`UPDATE ${sourceTable} SET revision = 'en-2', body = 'Good night'`);
        finishFirstTranslation('Buen día');

        await expect(pending).resolves.toBe('stale');
        const readPublication = async () =>
          (await client.query('SELECT source_revision, body FROM variant_publication')).rows;
        expect(await readPublication()).toEqual([{ source_revision: 'en-1', body: 'Buenos días' }]);

        const lockSource = () =>
          pool.query(`SELECT revision FROM ${sourceTable} FOR UPDATE NOWAIT`);
        await expect(
          refresh(async () => {
            await expect(lockSource()).rejects.toMatchObject({ code: '55P03' });
          }),
        ).resolves.toBe('published');
        expect((await lockSource()).rows).toEqual([{ revision: 'en-2' }]);
        expect(await readPublication()).toEqual([
          { source_revision: 'en-2', body: 'Buenas noches' },
        ]);
        expect(translate.mock.calls).toEqual([['Good morning'], ['Good night']]);
      } finally {
        client.release();
      }
    } finally {
      try {
        await pool.query(`DROP TABLE IF EXISTS ${sourceTable}`);
      } finally {
        await pool.end();
        await container?.stop();
      }
    }
  });

  it('admits one Operation instance for the last persisted Workspace unit', async () => {
    const externalConnectionUri = process.env.ONTAHI_POSTGRES_TEST_URL || undefined;
    const container = externalConnectionUri
      ? undefined
      : await new PostgreSqlContainer('postgres:17-alpine').start();
    const pool = new Pool({
      connectionString: externalConnectionUri ?? container?.getConnectionUri(),
    });
    const tablePrefix = 'variant_' + randomUUID().replaceAll('-', '');
    const workspace = 'customer';
    const quotaTable = tablePrefix + '_quota';
    const publicationTable = tablePrefix + '_publication';
    try {
      await pool.query(`
        CREATE TABLE ${quotaTable} (
          id text PRIMARY KEY, subject_id text NOT NULL, resource_id text NOT NULL,
          remaining int NOT NULL CHECK (remaining >= 0), UNIQUE (subject_id, resource_id)
        );
        CREATE TABLE ${publicationTable} (
          workspace_id text PRIMARY KEY, source_revision text NOT NULL, body text NOT NULL
        );
        INSERT INTO ${quotaTable} VALUES
          ('customer-translation', 'customer', 'translation', 1),
          ('platform-translation', 'platform', 'translation', 1),
          ('customer-speech', 'customer', 'speech', 1);
        INSERT INTO ${publicationTable} VALUES ('customer', 'en-1', 'Buenos días');
      `);

      const Line = entity('MeteredTranslationProofLine', { id: field.id(), text: field.string() });
      let releaseReservationRace!: () => void;
      const reservationRace = new Promise<void>(resolve => {
        releaseReservationRace = resolve;
      });
      let reservationAttempts = 0;
      const reservationAbort = new AbortController();
      let finishTranslation!: (text: string) => void;
      const pendingTranslation = new Promise<string>(resolve => {
        finishTranslation = resolve;
      });
      const translate = vi.fn((_text: string) => pendingTranslation);
      const storage = createPostgresDataGraphStorage({
        pool,
        mappings: [
          postgresMapping({
            entity: ResourceQuota,
            table: quotaTable,
            columns: {
              id: 'id',
              subjectId: 'subject_id',
              resourceId: 'resource_id',
              remaining: 'remaining',
            },
          }),
        ],
      });
      const createRuntime = storage.createRuntime.bind(storage);
      const quotaStorage = {
        createRuntime() {
          const runtime = createRuntime();
          return {
            ...runtime,
            runEntityMutationCommand: (
              ...args: Parameters<typeof runtime.runEntityMutationCommand>
            ) =>
              Effect.promise(async () => {
                reservationAttempts += 1;
                if (reservationAttempts === 2) releaseReservationRace();
                await reservationRace;
                reservationAbort.signal.throwIfAborted();
              }).pipe(Effect.zipRight(runtime.runEntityMutationCommand(...args))),
          };
        },
      };
      const { translateToSpanish } = defineDomainOperationsForEntity(
        Line,
        {
          translateToSpanish: defineDomainOperation({
            input: graphSchema.object({ sourceRevision: field.string(), text: field.string() }),
            run: ({ sourceRevision, text }) =>
              Effect.tryPromise({
                try: async () => ({
                  sourceRevision,
                  text: await withServiceResourceAttempt(
                    { resourceId: 'translation', action: 'translate' },
                    () => translate(text),
                  ),
                }),
                catch: error =>
                  error instanceof ServiceResourceQuotaExhaustedError
                    ? createOperationFailure(error.code, error.message)
                    : createOperationFailure('translation_failed', 'Translation failed.'),
              }),
          }),
        },
        { exposure: 'server-only', layer: 'tests.derived-variants.quota' },
      );

      const refresh = async () => {
        const client = await pool.connect();
        try {
          const result = await withServiceResourceQuota(
            { storage: quotaStorage, subjectId: workspace, resourceId: 'translation' },
            () =>
              runServerDomainOperationRaw(translateToSpanish, {
                sourceRevision: 'en-2',
                text: 'Good night',
              }),
          );
          if (result.success && result.data) {
            await client.query(
              `UPDATE ${publicationTable} SET source_revision = $2, body = $3 WHERE workspace_id = $1`,
              [workspace, result.data.sourceRevision, result.data.text],
            );
          }
          return result;
        } finally {
          client.release();
        }
      };

      const readPublication = async () =>
        (
          await pool.query(
            `SELECT source_revision, body FROM ${publicationTable} WHERE workspace_id = $1`,
            [workspace],
          )
        ).rows;
      const unconfiguredProvider = vi.fn(async () => 'unused');
      await expect(
        withServiceResourceQuota({ storage, subjectId: 'missing', resourceId: 'translation' }, () =>
          withServiceResourceAttempt({ resourceId: 'translation' }, unconfiguredProvider),
        ),
      ).rejects.toBeInstanceOf(ServiceResourceQuotaExhaustedError);
      expect(unconfiguredProvider).not.toHaveBeenCalled();
      const attempts = [refresh(), refresh()];
      try {
        await expect(Promise.race(attempts)).resolves.toMatchObject({
          success: false,
          reason: 'service_resource_quota_exhausted',
        });
        expect(reservationAttempts).toBe(2);
        expect(await readPublication()).toEqual([{ source_revision: 'en-1', body: 'Buenos días' }]);
        expect(
          (
            await pool.query(
              `SELECT subject_id AS workspace_id, resource_id, remaining FROM ${quotaTable} ORDER BY subject_id, resource_id`,
            )
          ).rows,
        ).toEqual([
          { workspace_id: 'customer', resource_id: 'speech', remaining: 1 },
          { workspace_id: 'customer', resource_id: 'translation', remaining: 0 },
          { workspace_id: 'platform', resource_id: 'translation', remaining: 1 },
        ]);
      } finally {
        reservationAbort.abort();
        releaseReservationRace();
        finishTranslation('Buenas noches');
        await Promise.allSettled(attempts);
      }
      expect((await Promise.all(attempts)).map(result => result.success).sort()).toEqual([
        false,
        true,
      ]);
      expect(translate.mock.calls).toEqual([['Good night']]);
      expect(await readPublication()).toEqual([{ source_revision: 'en-2', body: 'Buenas noches' }]);
    } finally {
      try {
        await pool.query(`DROP TABLE IF EXISTS ${publicationTable}, ${quotaTable}`);
      } finally {
        await pool.end();
        await container?.stop();
      }
    }
  });
});
