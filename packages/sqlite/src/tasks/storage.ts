import { stringifyCanonicalJson } from '@ontahi/core';
import {
  applyTaskRunSourcePatch,
  createTaskStorageAdapter,
  duplicateTaskRunFailure,
  missingTaskRunFailure,
  normalizeTaskTrigger,
  type TaskRunCreateInput,
  type TaskRunIdentity,
  type TaskRunSource,
  type TaskStorage,
} from '@ontahi/core/runtime/server/tasks';
import { Effect, Schedule, Stream } from 'effect';

import { transact } from '../transaction.js';

import { initialize, type SqliteTaskDatabase } from './database.js';

const now = () => new Date().toISOString();

const decode = (row: unknown): TaskRunSource =>
  JSON.parse((row as { source: string }).source) as TaskRunSource;

/** Bind Task Storage to a host-owned synchronous SQLite connection. */
export const createSqliteTaskStorage = ({
  database,
  observationPollMs = 100,
}: {
  readonly database: SqliteTaskDatabase;
  readonly observationPollMs?: number;
}): TaskStorage => {
  if (!Number.isSafeInteger(observationPollMs) || observationPollMs <= 0)
    throw new RangeError('Task observation poll interval must be a positive integer.');
  initialize(database);
  const read = database.prepare(
    'SELECT source FROM ontahi_task_runs WHERE task_id = ? AND run_id = ?',
  );
  const insert = database.prepare(
    'INSERT INTO ontahi_task_runs (task_id, run_id, source) VALUES (?, ?, ?)',
  );
  const save = database.prepare(
    'UPDATE ontahi_task_runs SET source = ? WHERE task_id = ? AND run_id = ?',
  );
  const admitted = database.prepare(`
    SELECT runs.source
    FROM ontahi_task_admissions AS admission
    JOIN ontahi_task_runs AS runs ON runs.task_id = admission.task_id AND runs.run_id = admission.run_id
    WHERE admission.task_id = ? AND admission.policy = ? AND admission.admission_key = ?
  `);
  const setAdmission = database.prepare(`
    INSERT INTO ontahi_task_admissions (task_id, policy, admission_key, run_id)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (task_id, policy, admission_key) DO UPDATE SET run_id = excluded.run_id
  `);
  const runnableEventWaits = database.prepare(`
    SELECT task_id AS taskId, run_id AS runId
    FROM ontahi_task_runs
    WHERE task_id IN (SELECT value FROM json_each(?))
      AND json_extract(source, '$.runtime.name') = ?
      AND (json_type(source, '$.runtime.executionLease') IS NULL
        OR json_extract(source, '$.runtime.executionLease.expiresAt') <= ?)
      AND ((json_extract(source, '$.status') = 'waiting'
        AND json_type(source, '$.checkpoint.eventWait') = 'object'
        AND json_extract(source, '$.checkpoint.eventWait.onTimeout') IS NOT 'continue')
        OR (json_extract(source, '$.status') = 'running'
          AND json_type(source, '$.checkpoint.eventResume') = 'object'))
    ORDER BY json_extract(source, '$.updatedAt'), task_id, run_id
  `);

  const load = (ref: TaskRunIdentity) => {
    const row = read.get(ref.taskId, ref.runId);
    if (!row) throw missingTaskRunFailure(ref);
    return decode(row);
  };

  const create = (input: TaskRunCreateInput) => {
    if (read.get(input.taskId, input.runId)) throw duplicateTaskRunFailure(input);
    const createdAt = now();
    const source: TaskRunSource = {
      ...input,
      input: input.input,
      trigger: normalizeTaskTrigger(input.trigger),
      status: 'queued',
      createdAt,
      updatedAt: createdAt,
    };
    insert.run(source.taskId, source.runId, JSON.stringify(source));
    return source;
  };

  const patch = (source: TaskRunSource, changes: Partial<TaskRunSource>) => {
    const next = applyTaskRunSourcePatch(source, changes, changes.updatedAt ?? now());
    save.run(JSON.stringify(next), source.taskId, source.runId);
    return next;
  };

  const list = (where: string, parameters: (string | null)[], limit: number) =>
    database
      .prepare(`
      SELECT source FROM ontahi_task_runs
      WHERE ${where}
      ORDER BY json_extract(source, '$.createdAt') DESC, task_id, run_id LIMIT ?
    `)
      .all(...parameters, limit)
      .map(decode);

  const defer = <T>(work: () => T) => Promise.resolve().then(work);
  const write = <T>(work: () => T) => defer(() => transact(database, work));

  const storage = createTaskStorageAdapter({
    create: input => write(() => create(input)),
    admit: (input, admission) =>
      write(() => {
        const parameters = [input.taskId, admission.policy, admission.key] as const;
        const row = admitted.get(...parameters);
        if (row) {
          const source = decode(row);
          if (
            ['queued', 'running', 'waiting'].includes(source.status) ||
            (source.status === 'failed' &&
              source.error?.code === 'task_effect_outcome_ambiguous') ||
            (admission.policy === 'skip-if-completed' && source.status === 'completed')
          ) {
            return { source, created: false };
          }
        }
        const source = create(input);
        setAdmission.run(...parameters, source.runId);
        return { source, created: true };
      }),
    load: ref => defer(() => load(ref)),
    update: (ref, changes) => write(() => patch(load(ref), changes)),
    updateIfStatus: (ref, status, changes, expected) =>
      write(() => {
        const source = load(ref);
        if (source.status !== status) return undefined;
        if (expected) {
          if (
            stringifyCanonicalJson(source.runtime ?? null) !==
            stringifyCanonicalJson(expected.runtime ?? null)
          )
            return undefined;
          const lease = source.runtime?.executionLease;
          const expiresAt = lease ? Date.parse(lease.expiresAt) : undefined;
          const currentTime = Date.now();
          if (
            expected.leaseState === 'live' &&
            !(expiresAt !== undefined && expiresAt > currentTime)
          )
            return undefined;
          if (
            expected.leaseState === 'available' &&
            !(expiresAt === undefined || expiresAt <= currentTime)
          )
            return undefined;
        }
        return patch(source, changes);
      }),
    claim: (ref, kind, waitId, checkpoint) =>
      write(() => {
        const source = load(ref);
        if (source.status !== 'waiting' || source.checkpoint?.[kind]?.id !== waitId)
          return undefined;
        return patch(source, { status: 'running', checkpoint });
      }),
    cancelEvent: (ref, waitId, status, error) =>
      write(() => {
        const source = load(ref);
        if (source.status !== 'waiting' || source.checkpoint?.eventWait?.id !== waitId)
          return undefined;
        const completedAt = now();
        return patch(
          { ...source, error },
          {
            status,
            checkpoint: undefined,
            completedAt,
            updatedAt: completedAt,
          },
        );
      }),
    listRecent: limit => defer(() => list('1', [], limit)),
    listRecentForActor: (actor, limit) =>
      defer(() =>
        list(
          `json_extract(source, '$.trigger.actor.kind') = ?
          AND (? IS NULL OR json_extract(source, '$.trigger.actor.id') = ?)`,
          [actor.kind, actor.id ?? null, actor.id ?? null],
          limit,
        ),
      ),
    listBySubject: ({ subject, statuses, limit }) =>
      defer(() => {
        const statusFilter = statuses?.length
          ? `AND json_extract(source, '$.status') IN (${statuses.map(() => '?').join(', ')})`
          : '';
        return list(
          `json_extract(source, '$.subject.type') = ? AND json_extract(source, '$.subject.id') = ?
          ${statusFilter}`,
          [subject.type, subject.id, ...(statuses ?? [])],
          limit,
        );
      }),
  });
  return {
    ...storage,
    listRunnableEventWaits: (runtimeName, taskIds) =>
      Effect.try({
        try: () =>
          runnableEventWaits.all(JSON.stringify(taskIds), runtimeName, now()) as TaskRunIdentity[],
        catch: cause => ({
          reason: 'task_run_store_failed',
          message: 'Failed to list runnable SQLite Event waits.',
          cause: cause instanceof Error ? cause.message : String(cause),
        }),
      }),
    observeSnapshots: ref =>
      Stream.repeatEffectWithSchedule(
        storage.getSnapshot(ref),
        Schedule.spaced(observationPollMs),
      ).pipe(
        Stream.changesWith(
          (previous, current) => JSON.stringify(previous) === JSON.stringify(current),
        ),
      ),
  };
};
