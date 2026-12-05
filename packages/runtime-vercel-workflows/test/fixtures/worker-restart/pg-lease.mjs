import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

export class SubmissionLeaseLost extends Error {
  constructor() {
    super('Submission lease lost.');
  }
}

export const createPostgresSubmissionLease = ({ connectionString, pgModule, owner }) => {
  const require = createRequire(import.meta.url);
  const { Pool } = require(pgModule);
  const pool = new Pool({ connectionString });
  const leaseMs = 6_000;

  const read = async ref => {
    const { rows } = await pool.query(
      `SELECT owner, expires_at AS "expiresAt", expires_at <= clock_timestamp() AS expired
       FROM submission_leases WHERE task_id = $1 AND run_id = $2`,
      [ref.taskId, ref.runId],
    );
    return rows[0];
  };

  const claim = async (ref, recover, onContention) => {
    const key = [ref.taskId, ref.runId];
    const token = randomUUID();
    const signal = AbortSignal.timeout(20_000);
    let acquiredAt;
    while (!acquiredAt) {
      const { rows } = await pool.query(
        `INSERT INTO submission_leases (task_id, run_id, owner, token, acquired_at, expires_at)
         VALUES ($1, $2, $3, $4, clock_timestamp(), clock_timestamp() + $5 * interval '1 millisecond')
         ON CONFLICT (task_id, run_id) DO UPDATE
         SET owner = EXCLUDED.owner, token = EXCLUDED.token,
             acquired_at = clock_timestamp(), expires_at = clock_timestamp() + $5 * interval '1 millisecond'
         WHERE submission_leases.expires_at <= clock_timestamp()
         RETURNING acquired_at AS "acquiredAt"`,
        [...key, owner, token, leaseMs],
      );
      acquiredAt = rows[0]?.acquiredAt;
      if (!acquiredAt) {
        onContention();
        await delay(40, undefined, { signal });
      }
    }

    const renew = async () => {
      const { rowCount } = await pool.query(
        `UPDATE submission_leases SET expires_at = clock_timestamp() + $4 * interval '1 millisecond'
         WHERE task_id = $1 AND run_id = $2 AND token = $3 AND expires_at > clock_timestamp()`,
        [...key, token, leaseMs],
      );
      if (rowCount !== 1) throw new SubmissionLeaseLost();
    };
    const stop = new AbortController();
    const heartbeat = (async () => {
      while (!stop.signal.aborted) {
        await delay(500, undefined, { signal: stop.signal });
        await renew();
      }
    })().catch(error => {
      if (!stop.signal.aborted) console.error(error);
    });

    try {
      return await recover({ acquiredAt, assertOwned: renew });
    } finally {
      stop.abort();
      await heartbeat;
      await pool.query(
        'DELETE FROM submission_leases WHERE task_id = $1 AND run_id = $2 AND token = $3',
        [...key, token],
      );
    }
  };

  return { claim, read };
};
