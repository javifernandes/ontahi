import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { expect, it, vi } from 'vitest';

const execute = promisify(execFile);
const packageRoot = fileURLToPath(new URL('../', import.meta.url));

it.each([
  'persisted hook',
  'external write in flight',
  'pending timer',
  'event wins',
  'deadline wins',
  'retry succeeds after backoff',
  'retry exhausts after backoff',
] as const)(
  'recovers the same Workflow and Ontahí run after worker death at %s',
  async scenario => {
    const directory = await mkdtemp(join(tmpdir(), 'ontahi-vercel-restart-'));
    const provider = scenario === 'external write in flight' ? await createProvider() : undefined;
    const retry =
      scenario === 'retry succeeds after backoff'
        ? 'success'
        : scenario === 'retry exhausts after backoff'
          ? 'exhausted'
          : undefined;
    const timer = scenario === 'pending timer' || retry !== undefined;
    const retryCalls = async () =>
      (await readFile(join(directory, 'retry-attempts.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map(
          line =>
            JSON.parse(line) as {
              input: string;
              providerKey: string;
              pid: number;
              calledAt: number;
            },
        );
    const eventRace = scenario === 'event wins' || scenario === 'deadline wins';
    const env = {
      ...process.env,
      FIXTURE_PROVIDER_URL: provider?.origin,
      FIXTURE_TIMER: timer ? '1' : '0',
      FIXTURE_RETRY: retry ?? '',
      FIXTURE_EVENT_RACE: eventRace ? '1' : '0',
      ONTAHI_EVENT_WAITS_URL: new URL('../dist/event-waits.js', import.meta.url).href,
      ONTAHI_LIFECYCLE_URL: new URL('../dist/lifecycle.js', import.meta.url).href,
      WORKFLOW_TARGET_WORLD: 'local',
      WORKFLOW_LOCAL_DATA_DIR: join(directory, 'workflow-data'),
      ONTAHI_EXECUTOR_URL: new URL('../dist/executor.js', import.meta.url).href,
      ONTAHI_RUNTIME_URL: new URL('../dist/runtime.js', import.meta.url).href,
    };
    const workers: ReturnType<typeof launch>[] = [];
    const start = async () => {
      const worker = launch(directory, env);
      workers.push(worker);
      return { ...worker, origin: await worker.ready };
    };

    try {
      await buildFixture(directory, env);

      const first = await start();
      const ref = (await request(first.origin, '/start')) as {
        taskId: string;
        runId: string;
        workflowRunId: string;
      };
      expect(ref).toMatchObject({
        taskId: 'Fixture.recover',
        runId: expect.any(String),
        workflowRunId: expect.any(String),
      });
      const parked = await vi.waitFor(
        async () => {
          const pending = (await request(first.origin, '/checkpoint', ref)) as {
            checkpoint: {
              eventWait?: { timeoutAt: string };
              timer?: { dueAtMs: number };
              state: { retry?: { prepared: { providerKey: string } } };
            };
          };
          expect(pending).toMatchObject({
            ...(timer || eventRace ? { timerPending: true } : { hookReady: true }),
            checkpoint: {
              state: {
                step: 'resume',
                token: 'saved-value',
                writtenByPid: first.child.pid,
                ...(retry
                  ? {
                      retry: {
                        attempt: 2,
                        policy: { maxAttempts: 2, backoff: { kind: 'fixed', delayMs: 8000 } },
                        prepared: { providerKey: expect.stringMatching(/^[a-f0-9]{64}$/) },
                      },
                    }
                  : {}),
              },
              ...(timer ? { timer: { dueAtMs: expect.any(Number) } } : {}),
              ...(eventRace
                ? { eventWait: { onTimeout: 'continue', timeoutAt: expect.any(String) } }
                : {}),
            },
          });
          return pending;
        },
        { timeout: 15_000 },
      );

      if (provider) {
        await request(first.origin, '/resume', ref);
        await vi.waitFor(
          () => {
            expect(provider.writes()).toBe(1);
            expect(provider.committed.size).toBe(1);
          },
          { timeout: 15_000 },
        );
      }
      if (timer) {
        expect(await request(first.origin, '/result', ref)).toMatchObject({
          workflowRunId: ref.workflowRunId,
          status: 'running',
          task: { status: 'waiting', waitingOn: { kind: 'timer', dueAt: expect.any(String) } },
        });
      }
      const providerKey = parked.checkpoint.state.retry?.prepared.providerKey;
      const dueAtMs = parked.checkpoint.timer?.dueAtMs;
      if (retry) {
        expect(Date.now()).toBeLessThan(dueAtMs!);
        expect(await retryCalls()).toEqual([
          { input: 'Ada', providerKey, pid: first.child.pid, calledAt: expect.any(Number) },
        ]);
      }
      expect(first.child.kill('SIGKILL')).toBe(true);
      expect(await first.exited).toMatchObject({ signal: 'SIGKILL' });
      const second = await start();
      expect(second.child.pid).not.toBe(first.child.pid);
      if (scenario === 'event wins') {
        const occurrence = (await request(second.origin, '/event', {
          occurrenceId: 'early-event',
        })) as { occurredAt: string };
        expect(Date.parse(occurrence.occurredAt)).toBeLessThan(
          Date.parse(parked.checkpoint.eventWait!.timeoutAt),
        );
      }
      if (!provider && !timer && !eventRace) {
        expect(await request(second.origin, '/checkpoint', ref)).toMatchObject({
          hookReady: true,
          checkpoint: { state: { writtenByPid: first.child.pid } },
        });
        await request(second.origin, '/resume', ref);
      }
      const recovered = {
        step: 'resume',
        token: 'saved-value',
        writtenByPid: first.child.pid,
        resumedByPid: second.child.pid,
        ...(eventRace ? { winner: scenario === 'event wins' ? 'early-event' : 'timeout' } : {}),
        ...(provider || retry === 'success' ? { customer: { id: 'customer-1', name: 'Ada' } } : {}),
      };
      const result = await vi.waitFor(
        async () => {
          const snapshot = (await request(second.origin, '/result', ref)) as {
            status: string;
            failure?: string;
            taskError?: unknown;
          };
          expect(['completed', 'failed', 'cancelled']).toContain(snapshot.status);
          return snapshot;
        },
        { timeout: 20_000 },
      );
      const expectedTask =
        retry === 'exhausted'
          ? { status: 'failed', error: { code: 'task_effect_retry_exhausted' } }
          : { status: 'completed', result: recovered };
      expect(
        result,
        JSON.stringify({ failure: result.failure, taskError: result.taskError }),
      ).toMatchObject({
        workflowRunId: ref.workflowRunId,
        status: expectedTask.status,
        ...(retry === 'exhausted' ? {} : { result: recovered }),
        task: { taskId: ref.taskId, runId: ref.runId, ...expectedTask },
      });
      if (retry) {
        const attempts = await retryCalls();
        expect(attempts).toEqual([
          { input: 'Ada', providerKey, pid: first.child.pid, calledAt: expect.any(Number) },
          { input: 'Ada', providerKey, pid: second.child.pid, calledAt: expect.any(Number) },
        ]);
        expect(attempts[1]!.calledAt).toBeGreaterThanOrEqual(dueAtMs!);
      }
      if (eventRace) {
        await request(second.origin, '/event', { occurrenceId: 'late-event' });
        expect(await request(second.origin, '/result', ref)).toMatchObject({
          workflowRunId: ref.workflowRunId,
          status: 'completed',
          result: recovered,
          task: { taskId: ref.taskId, runId: ref.runId, status: 'completed', result: recovered },
        });
      }
      if (timer || eventRace) {
        const continuations = await readFile(join(directory, 'timer-continuations.log'), 'utf8');
        expect(continuations.trim().split('\n')).toEqual([String(second.child.pid)]);
      }
      if (provider) {
        expect(provider.writes()).toBe(1);
        expect(provider.committed.size).toBe(1);
      }
    } finally {
      await Promise.all(
        workers.map(worker => {
          worker.child.kill('SIGKILL');
          return worker.exited;
        }),
      );
      await provider?.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  75_000,
);

it.each([
  { crashPoint: 'before submission' },
  { crashPoint: 'response lost' },
  { crashPoint: 'recorded before send' },
  { crashPoint: 'recorded response lost' },
  { crashPoint: 'recorded before send', killOwnerAt: 'claimed' },
  { crashPoint: 'recorded before send', killOwnerAt: 'before linkage' },
] as const)(
  'checks competing dispatchers after $crashPoint (kill claim owner at $killOwnerAt)',
  async scenario => {
    const { crashPoint } = scenario;
    const killOwnerAt = 'killOwnerAt' in scenario ? scenario.killOwnerAt : undefined;
    const accepted = crashPoint.endsWith('response lost');
    const recorded = crashPoint.startsWith('recorded');
    const canRecover = recorded || !accepted;
    const directory = await mkdtemp(join(tmpdir(), 'ontahi-vercel-admission-'));
    const env = {
      ...process.env,
      WORKFLOW_TARGET_WORLD: 'local',
      WORKFLOW_LOCAL_DATA_DIR: join(directory, 'workflow-data'),
      ONTAHI_EXECUTOR_URL: new URL('../dist/executor.js', import.meta.url).href,
      ONTAHI_RUNTIME_URL: new URL('../dist/runtime.js', import.meta.url).href,
    };
    let claimPort: number;
    const workers: ReturnType<typeof launch>[] = [];
    const start = async (options: NodeJS.ProcessEnv = {}) => {
      const worker = launch(directory, {
        ...env,
        FIXTURE_CLAIM_PORT: String(claimPort),
        ...options,
      });
      workers.push(worker);
      return { ...worker, origin: await worker.ready };
    };
    const ref = { taskId: 'Fixture.recover', runId: 'original-task-run' };
    try {
      await buildFixture(directory, env);
      claimPort = await reserveClaimPort();
      const first = await start({ FIXTURE_SUBMISSION_CRASH: crashPoint });
      // The gate withholds the response until this process is killed.
      const interrupted = fetch(new URL('/admit', first.origin), {
        method: 'POST',
        body: JSON.stringify({ runId: ref.runId }),
        signal: AbortSignal.timeout(30_000),
      }).then(
        () => 'response received',
        () => 'response lost',
      );
      const beforeKill = await vi.waitFor(
        async () => {
          const submission = (await request(first.origin, '/submission', ref)) as {
            recordedWorkflowRunId?: string;
            runs: { runId: string; status: string }[];
          };
          expect(submission).toMatchObject({
            reachedBoundary: crashPoint,
            hookReady: accepted,
            task: {
              status: accepted ? 'waiting' : 'queued',
              runtime:
                crashPoint === 'before submission'
                  ? { name: 'vercel-workflow' }
                  : { name: 'vercel-workflow', submissionPending: true },
            },
          });
          expect(submission.runs).toHaveLength(accepted ? 1 : 0);
          if (recorded) expect(submission.recordedWorkflowRunId).toEqual(expect.any(String));
          return submission;
        },
        { timeout: 15_000 },
      );
      expect(first.child.kill('SIGKILL')).toBe(true);
      await expect(first.exited).resolves.toMatchObject({ signal: 'SIGKILL' });
      await expect(interrupted).resolves.toBe('response lost');

      const replacement = await start({
        FIXTURE_PAUSE_RECOVERY: canRecover ? (killOwnerAt ?? 'claimed') : undefined,
      });
      const competitor = canRecover ? await start({ FIXTURE_DISPATCH_ONLY: '1' }) : undefined;
      const retry = (origin = replacement.origin) =>
        request(origin, '/admit', { runId: 'replacement-proposal' });
      const repeated = await Promise.all([retry(), retry(competitor?.origin)]);
      for (const attempt of repeated) {
        expect(attempt).toMatchObject({
          ...ref,
          admission: 'reused',
          status: accepted ? 'waiting' : 'queued',
        });
      }
      const afterRetry = await request(replacement.origin, '/submission', ref);
      if (!accepted) {
        expect(afterRetry).toMatchObject({ task: { status: 'queued' }, runs: [] });
      } else {
        const originalWorkflow = beforeKill.runs[0]!;
        expect(afterRetry).toMatchObject({
          task: {
            status: 'waiting',
            runtime: { name: 'vercel-workflow', submissionPending: true },
          },
          runs: [{ runId: originalWorkflow.runId }],
          hookReady: true,
        });
        expect(afterRetry).not.toHaveProperty('task.runtime.runId');
      }
      const originalRunId = beforeKill.runs[0]?.runId;
      if (recorded && accepted) {
        expect(beforeKill.recordedWorkflowRunId).toBe(originalRunId);
      }
      let workflowRunId = originalRunId;
      // The baseline lost-response case has no journal entry and cannot safely recover by ID.
      if (competitor) {
        const recover = (origin: string) =>
          request(origin, '/recover-submission', ref, 20_000) as Promise<{
            task: typeof ref;
            runId: string;
            action: string;
          }>;
        const expectRecoveryState = (origin: string, recoveryState: string) =>
          vi.waitFor(
            async () => {
              expect(await request(origin, '/submission', ref)).toMatchObject({ recoveryState });
            },
            { timeout: 8_000 },
          );
        const compete = async () => {
          await expectRecoveryState(replacement.origin, killOwnerAt ?? 'claimed');
          const pending = recover(competitor.origin);
          const release = async () => {
            await expectRecoveryState(competitor.origin, 'contended');
            if (!killOwnerAt) {
              await request(replacement.origin, '/recovery-gate', ref);
              return;
            }
            await vi.waitFor(
              async () => {
                const submission = await request(replacement.origin, '/submission', ref);
                const dispatched = killOwnerAt === 'before linkage';
                expect(submission).toMatchObject({
                  hookReady: dispatched,
                  runs: dispatched ? [{ runId: beforeKill.recordedWorkflowRunId }] : [],
                });
                expect(submission).not.toHaveProperty('task.runtime.runId');
              },
              { timeout: 8_000 },
            );
            expect(replacement.child.kill('SIGKILL')).toBe(true);
            await expect(replacement.exited).resolves.toMatchObject({ signal: 'SIGKILL' });
          };
          const [result] = await Promise.all([pending, release()]);
          return result;
        };
        expect(competitor.child.pid).not.toBe(replacement.child.pid);
        const owner = recover(replacement.origin);
        if (killOwnerAt) {
          const [interrupted, successor] = await Promise.all([owner.catch(() => null), compete()]);
          expect(interrupted).toBeNull();
          expect(successor).toEqual({
            task: ref,
            runId: beforeKill.recordedWorkflowRunId,
            action: killOwnerAt === 'claimed' ? 'dispatched' : 'linked',
          });
          workflowRunId = successor.runId;
        } else {
          const [winner, follower] = await Promise.all([owner, compete()]);
          expect(winner).toMatchObject({ task: ref, action: accepted ? 'linked' : 'dispatched' });
          if (recorded) expect(winner.runId).toBe(beforeKill.recordedWorkflowRunId);
          else expect(winner.runId).toEqual(expect.any(String));
          workflowRunId = winner.runId;
          expect(follower).toEqual({ task: ref, runId: workflowRunId, action: 'reused' });
        }
      } else {
        const blocked = await fetch(new URL('/recover-submission', replacement.origin), {
          method: 'POST',
          body: JSON.stringify(ref),
          signal: AbortSignal.timeout(5_000),
        });
        expect(blocked.status).toBe(409);
        expect(await blocked.json()).toEqual({ reason: 'submission_identity_unknown' });
      }
      const finisher = killOwnerAt ? competitor! : replacement;
      await vi.waitFor(
        async () => {
          expect(await request(finisher.origin, '/submission', ref)).toMatchObject({
            hookReady: true,
            task: {
              status: 'waiting',
              ...(canRecover ? { runtime: { runId: workflowRunId } } : {}),
            },
            runs: [{ runId: workflowRunId }],
          });
        },
        { timeout: 15_000 },
      );
      await request(finisher.origin, '/resume', ref);
      await vi.waitFor(
        async () => {
          expect(await request(finisher.origin, '/submission', ref)).toMatchObject({
            task: { status: 'completed' },
            runs: [{ runId: workflowRunId, status: 'completed' }],
          });
        },
        { timeout: 15_000 },
      );
      expect(await retry(finisher.origin)).toMatchObject({
        ...ref,
        admission: 'already-completed',
      });
    } finally {
      await Promise.all(
        workers.map(worker => {
          worker.child.kill('SIGKILL');
          return worker.exited;
        }),
      );
      await rm(directory, { recursive: true, force: true });
    }
  },
  75_000,
);

it.skipIf(process.env.ONTAHI_VERCEL_DOCKER_LEASE_PROOF !== '1').each([
  { interruption: 'claimed', ownerStops: 'killed' },
  { interruption: 'before enqueue', ownerStops: 'killed' },
  { interruption: 'queue accepted', ownerStops: 'killed' },
  { interruption: 'before linkage', ownerStops: 'killed' },
  { interruption: 'before dispatch', ownerStops: 'paused' },
  { interruption: 'before linkage', ownerStops: 'paused' },
  { interruption: 'before dispatch', ownerStops: 'in-flight' },
  { interruption: 'accepted response held', ownerStops: 'in-flight' },
] as const)(
  'takes over a PostgreSQL submission lease across containers after $interruption ($ownerStops)',
  async ({ interruption, ownerStops }) => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'ontahi-vercel-pg-lease-')));
    const ref = { taskId: 'Fixture.recover', runId: 'original-task-run' };
    const env = {
      WORKFLOW_TARGET_WORLD: 'local',
      WORKFLOW_LOCAL_DATA_DIR: join(directory, 'workflow-data'),
      ONTAHI_EXECUTOR_URL: new URL('../dist/executor.js', import.meta.url).href,
      ONTAHI_RUNTIME_URL: new URL('../dist/runtime.js', import.meta.url).href,
    };
    const infrastructure = await createDockerLeaseHosts(directory, env);
    try {
      await buildFixture(directory, { ...process.env, ...env });
      const initial = await infrastructure.start('initial', {
        FIXTURE_SUBMISSION_CRASH: 'recorded before send',
        FIXTURE_INIT_TASK_STORAGE: '1',
      });
      const submit = request(initial.origin, '/admit', { runId: ref.runId }, 30_000).catch(
        () => null,
      );
      const staged = await vi.waitFor(
        async () => {
          const state = (await request(initial.origin, '/submission', ref)) as {
            recordedWorkflowRunId: string;
          };
          expect(state).toMatchObject({
            reachedBoundary: 'recorded before send',
            recordedWorkflowRunId: expect.any(String),
            runs: [],
          });
          return state;
        },
        { timeout: 10_000 },
      );
      await infrastructure.kill(initial);
      expect(await submit).toBeNull();

      const inFlight = ownerStops === 'in-flight';
      const queueAckLost = interruption === 'queue accepted';
      const acceptFirst = interruption === 'accepted response held';
      const successor = await infrastructure.start('successor', {
        FIXTURE_DISPATCH_ONLY: '1',
        ...(queueAckLost ? { FIXTURE_HOLD_FIRST_FLOW: '1' } : {}),
        ...(inFlight
          ? { FIXTURE_DELAYED_PROVIDER: acceptFirst ? 'after-acceptance' : 'before-acceptance' }
          : {}),
      });
      const owner = await infrastructure.start(
        'owner',
        inFlight
          ? { FIXTURE_LATE_PROVIDER_URL: `http://${successor.name}:8080/delayed-provider-create` }
          : {
              FIXTURE_PAUSE_RECOVERY: interruption,
              ...(ownerStops === 'paused' && interruption === 'before linkage'
                ? { FIXTURE_STALE_LINK_ID: 'wrun_stale_must_not_attach' }
                : {}),
              ...(queueAckLost ? { FIXTURE_FLOW_RELAY: `http://${successor.name}:8080` } : {}),
            },
      );
      expect(owner.id).not.toBe(successor.id);
      const sending = fetch(new URL('/recover-submission', owner.origin), {
        method: 'POST',
        body: JSON.stringify(ref),
        signal: AbortSignal.timeout(30_000),
      }).catch(() => null);
      const existingPending = interruption === 'before enqueue' || queueAckLost;
      const dispatched = interruption === 'before linkage' || acceptFirst;
      const ownerToken = await vi.waitFor(
        async () => {
          const state = (await request(owner.origin, '/submission', ref)) as {
            lease: { token: string };
          };
          expect(state).toMatchObject({
            recoveryState: inFlight ? 'before dispatch' : interruption,
            lease: { token: expect.any(String), expired: false },
            hookReady: dispatched,
            runs: existingPending
              ? [{ runId: staged.recordedWorkflowRunId, status: 'pending' }]
              : dispatched
                ? [{ runId: staged.recordedWorkflowRunId }]
                : [],
          });
          expect(state).not.toHaveProperty('task.runtime.runId');
          return state.lease.token;
        },
        { timeout: 10_000 },
      );

      if (queueAckLost) {
        await vi.waitFor(
          async () => {
            expect(await request(successor.origin, '/submission', ref)).toMatchObject({
              heldDelivery: { outcome: 'pending' },
              hookReady: false,
              runs: [{ runId: staged.recordedWorkflowRunId, status: 'pending' }],
            });
          },
          { timeout: 10_000 },
        );
      }

      if (inFlight) {
        await vi.waitFor(
          async () => {
            expect(await request(successor.origin, '/submission', ref)).toMatchObject({
              delayedCreate: {
                runId: staged.recordedWorkflowRunId,
                outcome: acceptFirst ? 'accepted-pending' : 'pending',
              },
              runs: acceptFirst ? [{ runId: staged.recordedWorkflowRunId }] : [],
            });
          },
          { timeout: 10_000 },
        );
      }

      const pending = request(successor.origin, '/recover-submission', ref, 30_000) as Promise<{
        acquiredAt: string;
      }>;
      const interruptOwner = async () => {
        const observedExpiry = await vi.waitFor(
          async () => {
            const state = (await request(successor.origin, '/submission', ref)) as {
              lease: { expiresAt: string };
            };
            expect(state).toMatchObject({
              recoveryState: 'contended',
              lease: { token: ownerToken, expired: false },
            });
            return state.lease.expiresAt;
          },
          { timeout: 8_000 },
        );
        if (ownerStops === 'killed') {
          await infrastructure.kill(owner);
          expect(await sending).toBeNull();
        } else {
          await infrastructure.pause(owner);
        }
        return observedExpiry;
      };
      const [recovered, originalExpiry] = await Promise.all([pending, interruptOwner()]);
      expect(recovered).toMatchObject({
        task: ref,
        runId: staged.recordedWorkflowRunId,
        action: existingPending ? 'enqueued' : dispatched ? 'linked' : 'dispatched',
        acquiredAt: expect.any(String),
      });
      expect(Date.parse(recovered.acquiredAt)).toBeGreaterThanOrEqual(Date.parse(originalExpiry));

      await vi.waitFor(
        async () => {
          expect(await request(successor.origin, '/submission', ref)).toMatchObject({
            hookReady: true,
            task: { runtime: { runId: staged.recordedWorkflowRunId } },
            runs: [{ runId: staged.recordedWorkflowRunId }],
          });
        },
        { timeout: 15_000 },
      );
      if (ownerStops !== 'killed') {
        const linked = (await request(successor.origin, '/submission', ref)) as {
          task: unknown;
          runs: unknown;
        };
        await infrastructure.unpause(owner);
        if (inFlight) {
          await request(successor.origin, '/release-delayed-provider', ref);
        } else {
          await request(owner.origin, '/recovery-gate', ref);
        }
        const stale = await sending;
        expect(stale?.status).toBe(409);
        expect(await stale?.json()).toEqual({ reason: 'submission_lease_lost' });
        if (inFlight) {
          expect(await request(owner.origin, '/submission', ref)).toMatchObject({
            recoveryState: acceptFirst ? 'before enqueue' : 'before linkage',
          });
        }
        if (ownerStops === 'paused' && interruption === 'before linkage') {
          expect(await request(owner.origin, '/submission', ref)).toMatchObject({
            recoveryState: 'stale write rejected',
          });
        }
        expect(await request(successor.origin, '/submission', ref)).toMatchObject({
          task: linked.task,
          runs: linked.runs,
          ...(inFlight
            ? {
                delayedCreate: {
                  runId: staged.recordedWorkflowRunId,
                  outcome: acceptFirst ? 'created' : 'conflict',
                },
                createdEvents: 1,
              }
            : {}),
        });
      }

      if (queueAckLost) {
        await request(successor.origin, '/release-first-flow', ref);
        await vi.waitFor(
          async () => {
            expect(await request(successor.origin, '/submission', ref)).toMatchObject({
              heldDelivery: { outcome: 'handled', status: 200 },
              hookReady: true,
            });
          },
          { timeout: 10_000 },
        );
      }

      await request(successor.origin, '/resume', ref);
      await vi.waitFor(
        async () => {
          expect(await request(successor.origin, '/submission', ref)).toMatchObject({
            task: { status: 'completed' },
            runs: [{ runId: staged.recordedWorkflowRunId, status: 'completed' }],
          });
        },
        { timeout: 15_000 },
      );
      if (queueAckLost) {
        await request(successor.origin, '/drain-local-queue', ref);
        const audit = await readFile(join(directory, 'queue-continuations.jsonl'), 'utf8');
        expect(
          audit
            .trim()
            .split('\n')
            .map(line => JSON.parse(line)),
        ).toEqual([ref]);
      }
      if (existingPending) {
        expect(
          await request(successor.origin, '/submission', { ...ref, audit: true }),
        ).toMatchObject({
          createdEvents: 1,
          task: { status: 'completed', runtime: { runId: staged.recordedWorkflowRunId } },
          runs: [{ runId: staged.recordedWorkflowRunId, status: 'completed' }],
        });
      }
      expect(
        await request(successor.origin, '/admit', { runId: 'another-proposal' }),
      ).toMatchObject({
        ...ref,
        admission: 'already-completed',
      });
    } finally {
      await infrastructure.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  120_000,
);

it.skipIf(process.env.ONTAHI_VERCEL_DOCKER_LEASE_PROOF !== '1').each([
  { storage: 'legacy', boundary: 'before provider create' },
  { storage: 'legacy', boundary: 'after queue accepted' },
  { storage: 'Entities', boundary: 'before provider create' },
  { storage: 'Entities', boundary: 'after queue accepted' },
] as const)(
  'recovers the PostgreSQL $storage journal automatically after $boundary',
  async ({ storage, boundary }) => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'ontahi-vercel-journal-')));
    const ref = { taskId: 'Fixture.recover', runId: 'journaled-task-run' };
    const env = {
      ...(storage === 'Entities' ? { FIXTURE_ENTITY_TASK_STORAGE: '1' } : {}),
      WORKFLOW_TARGET_WORLD: 'local',
      WORKFLOW_LOCAL_DATA_DIR: join(directory, 'workflow-data'),
      ONTAHI_EXECUTOR_URL: new URL('../dist/executor.js', import.meta.url).href,
      ONTAHI_RUNTIME_URL: new URL('../dist/runtime.js', import.meta.url).href,
      FIXTURE_ADAPTER_RECOVERY: '1',
    };
    const infrastructure = await createDockerLeaseHosts(directory, env);
    try {
      await buildFixture(directory, { ...process.env, ...env });
      const accepted = boundary === 'after queue accepted';
      const successor = await infrastructure.start('successor', {
        FIXTURE_DISPATCH_ONLY: '1',
        ...(accepted ? { FIXTURE_HOLD_FIRST_FLOW: '1' } : {}),
      });
      const owner = await infrastructure.start('initial', {
        FIXTURE_ADAPTER_CRASH: boundary,
        FIXTURE_INIT_TASK_STORAGE: '1',
        ...(accepted ? { FIXTURE_FLOW_RELAY: `http://${successor.name}:8080` } : {}),
      });
      const submission = fetch(new URL('/admit', owner.origin), {
        method: 'POST',
        body: JSON.stringify({ runId: ref.runId }),
        signal: AbortSignal.timeout(30_000),
      }).catch(() => null);
      const staged = await vi.waitFor(
        async () => {
          const state = (await request(owner.origin, '/submission', ref)) as {
            recordedWorkflowRunId: string;
          };
          expect(state).toMatchObject({
            reachedBoundary: boundary,
            recordedWorkflowRunId: expect.any(String),
            lease: { expired: false },
            runs: accepted ? [{ status: 'pending' }] : [],
          });
          expect(state).not.toHaveProperty('task.runtime.runId');
          return state.recordedWorkflowRunId;
        },
        { timeout: 10_000 },
      );
      if (accepted) {
        await vi.waitFor(
          async () => {
            expect(await request(successor.origin, '/submission', ref)).toMatchObject({
              heldDelivery: { outcome: 'pending' },
            });
          },
          { timeout: 10_000 },
        );
      }
      await infrastructure.kill(owner);
      expect(await submission).toBeNull();

      await request(successor.origin, '/start-submission-worker', {});
      await vi.waitFor(
        async () => {
          expect(await request(successor.origin, '/submission', ref)).toMatchObject({
            task: { runtime: { name: 'vercel-workflow', runId: staged } },
            hookReady: true,
            runs: [{ runId: staged }],
          });
        },
        { timeout: 20_000 },
      );

      if (accepted) {
        await request(successor.origin, '/release-first-flow', ref);
        await vi.waitFor(
          async () => {
            expect(await request(successor.origin, '/submission', ref)).toMatchObject({
              heldDelivery: { outcome: 'handled', status: 200 },
            });
          },
          { timeout: 10_000 },
        );
      }

      await request(successor.origin, '/resume', ref);
      await vi.waitFor(
        async () => {
          const completed = await request(successor.origin, '/submission', { ...ref, audit: true });
          expect(completed).toMatchObject({
            createdEvents: 1,
            task: { status: 'completed', runtime: { name: 'vercel-workflow', runId: staged } },
            runs: [{ runId: staged, status: 'completed' }],
          });
          expect(completed).not.toHaveProperty('task.runtime.submissionJournal');
        },
        { timeout: 15_000 },
      );
      expect(
        await request(successor.origin, '/admit', { runId: 'replacement-proposal' }),
      ).toMatchObject({
        ...ref,
        admission: 'already-completed',
      });
      if (accepted) {
        await request(successor.origin, '/drain-local-queue', ref);
        const audit = await readFile(join(directory, 'queue-continuations.jsonl'), 'utf8');
        expect(
          audit
            .trim()
            .split('\n')
            .map(line => JSON.parse(line)),
        ).toEqual([ref]);
      }
    } finally {
      await infrastructure.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  120_000,
);

it
  .skipIf(process.env.ONTAHI_VERCEL_DOCKER_LEASE_PROOF !== '1')
  .each(['Timer', 'retained Event', 'Event before deadline', 'Event after deadline'] as const)(
  'resumes the same PostgreSQL Entity ref once after restarting during a %s',
  async wait => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'ontahi-vercel-entity-waits-')));
    const timer = wait === 'Timer';
    const hasDeadline = wait === 'Event before deadline' || wait === 'Event after deadline';
    const env = {
      FIXTURE_ENTITY_TASK_STORAGE: '1',
      ...(hasDeadline ? { FIXTURE_ENTITY_EVENT_DEADLINE: '1' } : {}),
      ...(timer ? { FIXTURE_TIMER: '1' } : { FIXTURE_EVENT_RACE: '1' }),
      WORKFLOW_TARGET_WORLD: 'local',
      WORKFLOW_LOCAL_DATA_DIR: join(directory, 'workflow-data'),
      ONTAHI_EXECUTOR_URL: new URL('../dist/executor.js', import.meta.url).href,
      ONTAHI_RUNTIME_URL: new URL('../dist/runtime.js', import.meta.url).href,
      ONTAHI_LIFECYCLE_URL: new URL('../dist/lifecycle.js', import.meta.url).href,
      ONTAHI_EVENT_WAITS_URL: new URL('../dist/event-waits.js', import.meta.url).href,
    };
    const infrastructure = await createDockerLeaseHosts(directory, env);
    try {
      await buildFixture(directory, { ...process.env, ...env });
      const ingress = hasDeadline
        ? await infrastructure.start('ingress', { FIXTURE_DISPATCH_ONLY: '1' })
        : undefined;
      const first = await infrastructure.start('initial', {});
      const ref = (await request(first.origin, '/start')) as {
        taskId: string;
        runId: string;
        workflowRunId: string;
      };
      const parked = await vi.waitFor(
        async () => {
          const snapshot = (await request(first.origin, '/checkpoint', ref)) as {
            checkpoint: { eventWait?: { timeoutAt?: string } };
          };
          expect(snapshot).toMatchObject({
            timerPending: true,
            checkpoint: {
              state: { step: 'resume', token: 'saved-value' },
              ...(timer
                ? { timer: { dueAtMs: expect.any(Number) } }
                : {
                    eventWait: {
                      id: 'ready',
                      eventId: 'FixtureReady',
                      ...(hasDeadline
                        ? { timeoutAt: expect.any(String), onTimeout: 'continue' }
                        : {}),
                    },
                  }),
            },
          });
          return snapshot;
        },
        { timeout: 15_000 },
      );
      await infrastructure.kill(first);

      const occurrences: string[] = [];
      if (ingress) {
        const deadline = Date.parse(parked.checkpoint.eventWait!.timeoutAt!);
        const waitForExpiry = () =>
          vi.waitFor(
            () => {
              expect(Date.now()).toBeGreaterThanOrEqual(deadline);
            },
            { timeout: 15_000 },
          );
        if (wait === 'Event after deadline') await waitForExpiry();
        const event = (await request(ingress.origin, '/event', {})) as {
          occurrenceId: string;
          occurredAt: string;
        };
        occurrences.push(event.occurrenceId);
        if (wait === 'Event before deadline') {
          expect(Date.parse(event.occurredAt)).toBeLessThan(deadline);
          await waitForExpiry();
        } else {
          expect(Date.parse(event.occurredAt)).toBeGreaterThanOrEqual(deadline);
        }
        await infrastructure.kill(ingress);
      }

      const restarted = await infrastructure.start('replacement', {});
      if (!timer && !hasDeadline) {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const event = (await request(restarted.origin, '/event', {})) as { occurrenceId: string };
          occurrences.push(event.occurrenceId);
        }
        expect(new Set(occurrences).size).toBe(2);
      }
      const { taskId, runId, workflowRunId } = ref;
      const result = await vi.waitFor(
        async () => {
          const snapshot = (await request(restarted.origin, '/result', ref)) as {
            status: string;
            failure?: string;
            taskError?: unknown;
            result?: { winner?: string };
          };
          expect(
            snapshot.status,
            JSON.stringify({ failure: snapshot.failure, error: snapshot.taskError }),
          ).toBe('completed');
          expect(snapshot).toMatchObject({
            workflowRunId,
            task: { taskId, runId, status: 'completed', result: { token: 'saved-value' } },
          });
          return snapshot;
        },
        { timeout: 20_000 },
      );
      if (!timer) {
        if (wait === 'Event after deadline') expect(result.result?.winner).toBe('timeout');
        else expect(occurrences).toContain(result.result?.winner);
        const deliveries = (await request(restarted.origin, '/event-deliveries', ref)) as Array<{
          state: string;
        }>;
        expect(deliveries.filter(delivery => delivery.state === 'acknowledged')).toEqual(
          wait === 'Event after deadline'
            ? []
            : [expect.objectContaining({ occurrenceId: result.result?.winner, attempt: 1 })],
        );
      }
      const audit = await readFile(join(directory, 'timer-continuations.log'), 'utf8');
      expect(audit.trim().split('\n')).toHaveLength(1);
    } finally {
      await infrastructure.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  120_000,
);

const createDockerLeaseHosts = async (directory: string, env: Record<string, string>) => {
  const docker = async (...args: string[]) =>
    (await execute('docker', args, { timeout: 45_000 })).stdout.trim();
  const network = `ontahi-lease-${randomUUID().slice(0, 10)}`;
  const database = `${network}-db`;
  const containers = new Set<string>();
  const paused = new Set<string>();
  const root = resolve(packageRoot, '../..');
  const depsRoot = resolve(await realpath(join(packageRoot, 'node_modules')), '../../..');
  const resolvePostgres = createRequire(join(depsRoot, 'packages/postgres/package.json')).resolve;
  const pgModule = resolvePostgres('pg');
  const postgresTasks = resolvePostgres('@ontahi/postgres/tasks');
  const close = async () => {
    await Promise.allSettled([...paused].map(container => docker('unpause', container)));
    await Promise.allSettled([...containers].map(container => docker('rm', '-f', container)));
    await docker('network', 'rm', network);
  };
  await docker('network', 'create', network);
  try {
    await docker(
      'run',
      '-d',
      '--name',
      database,
      '--network',
      network,
      '--network-alias',
      'claims',
      '-e',
      'POSTGRES_PASSWORD=fixture',
      'postgres:17-alpine',
    );
    containers.add(database);
    await vi.waitFor(
      async () => {
        await docker('exec', database, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres');
      },
      { timeout: 20_000, interval: 250 },
    );
    const start = async (label: string, options: Record<string, string>) => {
      const name = `${network}-${label}`;
      const variables = {
        ...env,
        ...options,
        FIXTURE_HTTP_PORT: '8080',
        FIXTURE_CLAIM_DATABASE_URL: 'postgresql://postgres:fixture@claims/postgres',
        FIXTURE_PG_MODULE: pgModule,
        ONTAHI_POSTGRES_TASKS_PATH: postgresTasks,
      };
      const id = await docker(
        'run',
        '-d',
        '--name',
        name,
        '--hostname',
        name,
        '--network',
        network,
        '-p',
        '127.0.0.1::8080',
        '-w',
        directory,
        '-v',
        `${directory}:${directory}`,
        ...[...new Set([root, depsRoot])].flatMap(path => ['-v', `${path}:${path}:ro`]),
        ...Object.entries(variables).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
        'node:20-alpine',
        'node',
        '--conditions=react-server',
        'worker.mjs',
      );
      containers.add(name);
      await vi.waitFor(
        async () => {
          expect(await docker('logs', name)).toContain('ready http://127.0.0.1:8080');
        },
        { timeout: 15_000, interval: 250 },
      );
      return { name, id, origin: `http://${await docker('port', name, '8080/tcp')}` };
    };
    const kill = async ({ name }: { name: string }) => {
      await docker('kill', '--signal', 'KILL', name);
      expect(await docker('inspect', '--format', '{{.State.ExitCode}}', name)).toBe('137');
    };
    const pause = async ({ name }: { name: string }) => {
      await docker('pause', name);
      paused.add(name);
      expect(
        await docker('inspect', '--format', '{{.State.Running}} {{.State.Paused}}', name),
      ).toBe('true true');
    };
    const unpause = async ({ name }: { name: string }) => {
      await docker('unpause', name);
      paused.delete(name);
    };
    return { start, kill, pause, unpause, close };
  } catch (error) {
    await close();
    throw error;
  }
};

const reserveClaimPort = async () => {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  await new Promise<void>((resolve, reject) =>
    server.close(error => (error ? reject(error) : resolve())),
  );
  if (!address || typeof address === 'string') throw new Error('Expected a TCP claim address.');
  return address.port;
};

const buildFixture = async (directory: string, env: NodeJS.ProcessEnv) => {
  await cp(join(packageRoot, 'test/fixtures/worker-restart'), directory, { recursive: true });
  await writeFile(join(directory, 'package.json'), '{"private":true}');
  await symlink(join(packageRoot, 'node_modules'), join(directory, 'node_modules'), 'dir');
  await execute(
    join(packageRoot, 'node_modules/.bin/workflow'),
    ['build', '--workflow-manifest', 'manifest.json'],
    {
      cwd: directory,
      env,
      // Coverage CI can compile this fixture alongside several other packages.
      timeout: 45_000,
    },
  );
};

const createProvider = async () => {
  const committed = new Map<string, object>();
  let writes = 0;
  const server = createServer(async (request, response) => {
    const reference = request.url ?? '';
    if (request.method === 'POST') {
      let payload = '';
      for await (const chunk of request.setEncoding('utf8')) payload += chunk;
      writes += 1;
      committed.set(reference, JSON.parse(payload) as object);
      // Keep the HTTP call in flight after committing. The worker process is killed before a reply.
      return;
    }
    const customer = committed.get(reference);
    response.writeHead(customer ? 200 : 404, { 'content-type': 'application/json' });
    response.end(JSON.stringify(customer ? { ...customer, id: 'customer-1' } : {}));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    committed,
    writes: () => writes,
    close: () =>
      new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
};

const request = async (origin: string, path: string, body?: unknown, timeoutMs = 5_000) => {
  const response = await fetch(new URL(path, origin), {
    method: 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok)
    throw new Error(`${path} returned ${response.status}: ${await response.text()}`);
  return response.json();
};

const launch = (cwd: string, env: NodeJS.ProcessEnv) => {
  const child = spawn(process.execPath, ['--conditions=react-server', 'worker.mjs'], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let diagnostics = '';
  child.stderr.on('data', chunk => {
    diagnostics += String(chunk);
  });
  const exited = new Promise<{ signal: NodeJS.Signals | null }>(resolve => {
    child.once('exit', (_code, signal) => resolve({ signal }));
    child.once('error', () => resolve({ signal: null }));
  });
  const ready = new Promise<string>((resolve, reject) => {
    const deadline = setTimeout(
      () => reject(new Error(`Worker startup timed out: ${diagnostics}`)),
      15_000,
    );
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (!line.startsWith('ready ')) return;
      clearTimeout(deadline);
      resolve(line.slice('ready '.length));
    });
    void exited.then(() => {
      clearTimeout(deadline);
      lines.close();
      reject(new Error(`Worker stopped before readiness: ${diagnostics}`));
    });
  });
  return { child, ready, exited };
};
