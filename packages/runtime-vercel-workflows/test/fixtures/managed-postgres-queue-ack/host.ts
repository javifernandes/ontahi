import { Effect } from 'effect';
import { Pool } from 'pg';
import { createPostgresTaskStorage, createPostgresTaskSchemaSql } from '@ontahi/postgres/tasks';
import { createVercelWorkflowTaskExecutor } from '@ontahi/runtime-vercel-workflows/executor';

export const pool = new Pool({ connectionString: process.env.PROBE_DATABASE_URL, max: 3 });
export const storage = createPostgresTaskStorage({ pool });
export const task = {
  id: 'Fixture.managedPostgresQueueReceipt',
  run: (_input: unknown, context: { runId: string }) =>
    Effect.tryPromise({
      try: async () => {
        await pool.query('INSERT INTO continuation_audit (run_id) VALUES ($1)', [context.runId]);
        return { runId: context.runId };
      },
      catch: error => ({ reason: 'probe_audit_failed', message: String(error) }),
    }),
};

export const initialize = async () => {
  for (const statement of createPostgresTaskSchemaSql()) await pool.query(statement);
  await pool.query('CREATE TABLE IF NOT EXISTS continuation_audit (run_id text NOT NULL)');
  await pool.query(
    'CREATE TABLE IF NOT EXISTS queue_receipt_audit (run_id text PRIMARY KEY, message_id text)',
  );
};

export const resume = (ref: { taskId: string; runId: string }) =>
  createVercelWorkflowTaskExecutor({
    taskRunStore: storage,
    getTaskDefinition: id => (id === task.id ? task : undefined),
  }).runTask(ref, () => Promise.reject(new Error('Unexpected nested step')));
