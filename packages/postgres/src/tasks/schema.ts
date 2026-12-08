import { createHash } from 'node:crypto';

import { deferredTaskRuntimeName } from '@ontahi/core/runtime/server/tasks';
import type { Pool } from 'pg';

export type PostgresTaskTableNames = { readonly runs?: string };

const DEFAULT_TASK_RUNS_TABLE = 'ontahi_task_runs';

const requireIdentifier = (value: string) => {
  if (value.length > 63 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new TypeError(`Invalid PostgreSQL Task table name: ${value}.`);
  }
  return value;
};

export const resolvePostgresTaskTableName = (tables?: PostgresTaskTableNames) =>
  requireIdentifier(tables?.runs ?? DEFAULT_TASK_RUNS_TABLE);

const derivedName = (table: string, suffix: string) => {
  const name = `${table}_${suffix}`;
  if (name.length <= 63) return name;
  const hash = createHash('sha256').update(name).digest('hex').slice(0, 16);
  return `${name.slice(0, 46)}_${hash}`;
};

export const resolveTaskObservationTableName = (tables?: PostgresTaskTableNames) =>
  derivedName(resolvePostgresTaskTableName(tables), 'observations');

export const taskAdmissionIndexPredicate = `admission_key IS NOT NULL AND (
  status IN ('queued', 'running', 'waiting')
  OR (status IN ('failed', 'cancelled') AND error ->> 'code' = 'task_effect_outcome_ambiguous')
  OR (admission_policy = 'skip-if-completed' AND status = 'completed')
)`;

export const runnableTaskCheckpointPredicate = `runtime ->> 'name' = '${deferredTaskRuntimeName}'
  AND status IN ('queued', 'running')
  AND checkpoint IS NOT NULL
  AND NOT (checkpoint ? 'interaction' OR checkpoint ? 'eventWait')`;

export const waitingTaskEventPredicate = `runtime ->> 'name' = '${deferredTaskRuntimeName}'
  AND status = 'waiting'
  AND checkpoint ? 'eventWait'`;

export const waitingTaskTimerPredicate = `runtime ->> 'name' = '${deferredTaskRuntimeName}'
  AND status = 'waiting'
  AND checkpoint ? 'timer'`;

export const discoverableTaskTimerPredicate = `((status = 'waiting' AND (
    checkpoint ? 'timer' OR checkpoint -> 'eventWait' ->> 'onTimeout' = 'continue'
  )) OR (status = 'running' AND checkpoint @> '{"timerResume":true}'::jsonb))`;

export const discoverableTaskEventPredicate = `((status = 'waiting'
    AND checkpoint ? 'eventWait' AND checkpoint -> 'eventWait' ->> 'onTimeout' IS DISTINCT FROM 'continue')
    OR (status = 'running' AND checkpoint ? 'eventResume'))`;

export const runnableTaskSubmissionPredicate = `runtime ->> 'submissionProtocol' = 'journal-v1'
  AND runtime ->> 'runId' IS NULL
  AND (status = 'queued' OR runtime ? 'submissionJournal')`;

const baseTaskRunColumns = [
  'task_id text NOT NULL',
  'run_id text NOT NULL',
  'status text NOT NULL',
  'input jsonb',
  'trigger jsonb NOT NULL',
  'subject jsonb',
  'runtime jsonb',
  'progress jsonb',
  'checkpoint jsonb',
  'result jsonb',
  'execution_metadata jsonb',
  'error jsonb',
  'created_at timestamptz NOT NULL',
  'started_at timestamptz',
  'updated_at timestamptz NOT NULL',
  'completed_at timestamptz',
];

const additionalTaskRunColumns = [
  'enqueue_trace jsonb',
  'execution_ordinal integer NOT NULL DEFAULT 0',
  'admission_key text',
  'admission_policy text',
  'worker_token text',
  'worker_lease_until timestamptz',
];

/**
 * Verify that the host's Task Runs table exposes every column required by this adapter.
 * Run with the same connection and search path as the Task Storage.
 */
export const verifyPostgresTaskRunSchema = async ({
  pool,
  tables,
}: {
  pool: Pick<Pool, 'query'>;
  tables?: PostgresTaskTableNames;
}): Promise<void> => {
  const table = resolvePostgresTaskTableName(tables);
  const { rows } = await pool.query<{ attname: string }>(
    `SELECT attname FROM pg_catalog.pg_attribute
     WHERE attrelid = pg_catalog.to_regclass($1)
       AND attnum > 0 AND NOT attisdropped`,
    [`"${table}"`],
  );
  const present = new Set(rows.map(row => row.attname));
  const missing = [...baseTaskRunColumns, ...additionalTaskRunColumns]
    .map(column => column.slice(0, column.indexOf(' ')))
    .filter(column => !present.has(column));
  if (missing.length > 0) {
    throw new Error(
      `PostgreSQL Task Runs table "${table}" is missing columns: ${missing.join(', ')}`,
    );
  }
};

export const createPostgresTaskSchemaSql = (tables?: PostgresTaskTableNames): readonly string[] => {
  const runs = `"${resolvePostgresTaskTableName(tables)}"`;
  const observations = `"${resolveTaskObservationTableName(tables)}"`;
  const recordSnapshot = `"${derivedName(resolvePostgresTaskTableName(tables), 'record_snapshot')}"`;
  return [
    `CREATE TABLE IF NOT EXISTS ${runs} (
      ${baseTaskRunColumns.join(',\n      ')},
      PRIMARY KEY (task_id, run_id)
    )`,
    `ALTER TABLE ${runs} ${additionalTaskRunColumns
      .map(column => `ADD COLUMN IF NOT EXISTS ${column}`)
      .join(',\n      ')}`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "${derivedName(resolvePostgresTaskTableName(tables), 'admission_uidx')}"
      ON ${runs} (task_id, admission_policy, admission_key) WHERE ${taskAdmissionIndexPredicate}`,
    `CREATE INDEX IF NOT EXISTS "${derivedName(resolvePostgresTaskTableName(tables), 'runnable_idx')}"
      ON ${runs} (task_id, created_at, run_id) WHERE ${runnableTaskCheckpointPredicate}`,
    `CREATE INDEX IF NOT EXISTS "${derivedName(resolvePostgresTaskTableName(tables), 'event_wait_idx')}"
      ON ${runs} (task_id, created_at, run_id) WHERE ${waitingTaskEventPredicate}`,
    `CREATE INDEX IF NOT EXISTS "${derivedName(resolvePostgresTaskTableName(tables), 'timer_wait_idx')}"
      ON ${runs} (task_id, ((checkpoint -> 'timer' ->> 'dueAtMs')::bigint)) WHERE ${waitingTaskTimerPredicate}`,
    `CREATE INDEX IF NOT EXISTS "${derivedName(resolvePostgresTaskTableName(tables), 'timer_wait_discovery_idx')}"
      ON ${runs} ((runtime ->> 'name'), task_id, updated_at, run_id) WHERE ${discoverableTaskTimerPredicate}`,
    `CREATE INDEX IF NOT EXISTS "${derivedName(resolvePostgresTaskTableName(tables), 'event_wait_discovery_idx')}"
      ON ${runs} ((runtime ->> 'name'), task_id, updated_at, run_id) WHERE ${discoverableTaskEventPredicate}`,
    `CREATE INDEX IF NOT EXISTS "${derivedName(resolvePostgresTaskTableName(tables), 'submission_discovery_idx')}"
      ON ${runs} ((runtime ->> 'name'), task_id, updated_at, run_id) WHERE ${runnableTaskSubmissionPredicate}`,
    `CREATE TABLE IF NOT EXISTS ${observations} (
      task_id text NOT NULL,
      run_id text NOT NULL,
      sequence bigint GENERATED ALWAYS AS IDENTITY,
      snapshot jsonb NOT NULL,
      PRIMARY KEY (task_id, run_id, sequence),
      FOREIGN KEY (task_id, run_id) REFERENCES ${runs} ON DELETE CASCADE
    )`,
    `CREATE OR REPLACE FUNCTION ${recordSnapshot}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'UPDATE' AND
          (to_jsonb(OLD) - ARRAY['worker_token', 'worker_lease_until']) =
          (to_jsonb(NEW) - ARRAY['worker_token', 'worker_lease_until'])
        THEN
          RETURN NEW;
        END IF;
        INSERT INTO ${observations} (task_id, run_id, snapshot)
        VALUES (NEW.task_id, NEW.run_id,
          jsonb_build_object(
            'task_id', NEW.task_id, 'run_id', NEW.run_id, 'status', NEW.status,
            'subject', NEW.subject, 'progress', NEW.progress, 'result', NEW.result,
            'execution_metadata', NEW.execution_metadata, 'error', NEW.error,
            'created_at', NEW.created_at, 'started_at', NEW.started_at,
            'updated_at', NEW.updated_at, 'completed_at', NEW.completed_at,
            'checkpoint', COALESCE((
              SELECT jsonb_object_agg(key, value) FROM jsonb_each(NEW.checkpoint)
              WHERE key IN ('interaction', 'eventWait', 'eventResume', 'timer')
            ), '{}'::jsonb)
          )
        );
        DELETE FROM ${observations}
        WHERE task_id = NEW.task_id AND run_id = NEW.run_id
          AND sequence < (
            SELECT sequence FROM ${observations}
            WHERE task_id = NEW.task_id AND run_id = NEW.run_id
            ORDER BY sequence DESC OFFSET 255 LIMIT 1
          );
        RETURN NEW;
      END
    $$`,
    `CREATE OR REPLACE TRIGGER ontahi_record_task_snapshot
      AFTER INSERT OR UPDATE ON ${runs}
      FOR EACH ROW WHEN (NEW.runtime ->> 'name' IN ('${deferredTaskRuntimeName}', 'vercel-workflow'))
      EXECUTE FUNCTION ${recordSnapshot}()`,
    `CREATE INDEX IF NOT EXISTS "${derivedName(resolvePostgresTaskTableName(tables), 'created_idx')}"
      ON ${runs} (created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS "${derivedName(resolvePostgresTaskTableName(tables), 'actor_idx')}"
      ON ${runs} ((trigger -> 'actor' ->> 'kind'), (trigger -> 'actor' ->> 'id'), created_at DESC)`,
  ];
};
