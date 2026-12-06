import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { duplicateTaskRunFailure, missingTaskRunFailure } from './failures.js';
import { applyTaskRunSourcePatch, createTaskStorageAdapter } from './storage-adapter.js';
import { normalizeTaskTrigger, taskTriggerActorMatches } from './triggers.js';
import type { TaskRunIdentity, TaskRunSource } from './types.js';

type TaskFile = { version: 1; runs: TaskRunSource[] };

const queues = new Map<string, Promise<unknown>>();
const now = () => new Date().toISOString();
const matches = (run: TaskRunIdentity, ref: TaskRunIdentity) =>
  run.taskId === ref.taskId && run.runId === ref.runId;

const findRun = (runs: TaskRunSource[], ref: TaskRunIdentity) => {
  const index = runs.findIndex(run => matches(run, ref));
  if (index === -1) throw missingTaskRunFailure(ref);
  return index;
};

/** Spike store for a single writer process, with no public package export. */
export const createJsonTaskStorage = (filename: string) => {
  const file = resolve(filename);
  const load = async (): Promise<TaskFile> => {
    const text = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return '{"version":1,"runs":[]}';
      throw error;
    });
    const data: TaskFile = JSON.parse(text);
    if (data?.version !== 1 || !Array.isArray(data.runs)) {
      throw new Error('Invalid JSON Task Storage file.');
    }
    return data;
  };

  const mutate = <T>(change: (runs: TaskRunSource[]) => T): Promise<T> => {
    const write = (queues.get(file) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const data = await load();
        const result = change(data.runs);
        if (result === undefined) return result;

        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        const temp = `${file}.${randomUUID()}.tmp`;
        try {
          await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
          await rename(temp, file);
        } finally {
          await rm(temp, { force: true });
        }
        return result;
      });
    queues.set(file, write);
    return write.finally(() => {
      if (queues.get(file) === write) queues.delete(file);
    });
  };

  const list = async (limit: number, predicate: (run: TaskRunSource) => boolean) =>
    (await load()).runs
      .filter(predicate)
      .sort((left, right) =>
        (right.createdAt ?? right.updatedAt).localeCompare(left.createdAt ?? left.updatedAt),
      )
      .slice(0, limit);

  return createTaskStorageAdapter({
    create: input =>
      mutate(runs => {
        if (runs.some(run => matches(run, input))) throw duplicateTaskRunFailure(input);
        const createdAt = now();
        const source: TaskRunSource = {
          ...input,
          input: input.input,
          trigger: normalizeTaskTrigger(input.trigger),
          status: 'queued',
          createdAt,
          updatedAt: createdAt,
        };
        runs.push(source);
        return source;
      }),
    update: (ref, patch) =>
      mutate(runs => {
        const index = findRun(runs, ref);
        const next = applyTaskRunSourcePatch(runs[index]!, patch, patch.updatedAt ?? now());
        runs[index] = next;
        return next;
      }),
    claim: (ref, kind, waitId, checkpoint) =>
      mutate(runs => {
        const index = findRun(runs, ref);
        const run = runs[index]!;
        if (run.status !== 'waiting' || run.checkpoint?.[kind]?.id !== waitId) return undefined;
        const next = applyTaskRunSourcePatch(run, { status: 'running', checkpoint }, now());
        runs[index] = next;
        return next;
      }),
    cancelEvent: (ref, waitId, status, error) =>
      mutate(runs => {
        const index = findRun(runs, ref);
        const run = runs[index]!;
        if (run.status !== 'waiting' || run.checkpoint?.eventWait?.id !== waitId) return undefined;
        const completedAt = now();
        const next: TaskRunSource = {
          ...run,
          checkpoint: undefined,
          status,
          error,
          completedAt,
          updatedAt: completedAt,
        };
        runs[index] = next;
        return next;
      }),
    load: async ref => {
      const { runs } = await load();
      return runs[findRun(runs, ref)]!;
    },
    listRecent: limit => list(limit, () => true),
    listRecentForActor: (actor, limit) =>
      list(limit, run => taskTriggerActorMatches(run.trigger, actor)),
    listBySubject: ({ subject, statuses, limit }) =>
      list(
        limit,
        run =>
          run.subject?.type === subject.type &&
          run.subject.id === subject.id &&
          (!statuses || statuses.includes(run.status)),
      ),
  });
};
