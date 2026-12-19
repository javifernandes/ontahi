import assert from 'node:assert/strict';

import { createEntityRef, field, mutateEntity, selection } from '@ontahi/core';
import { entity } from '@ontahi/core/runtime/server';

export const DurableOperationExecution = entity({
  name: 'DurableOperationExecution',
  fields: {
    id: field.id(),
    operationId: field.string(),
    status: field.enum(['pending', 'running', 'completed']),
    owner: field.nullable(field.string()),
    epoch: field.number(),
    leaseUntil: field.number(),
    checkpoint: field.nullable(field.string()),
    result: field.nullable(field.string()),
  },
});

export const createDurableExecutionTable = `
  CREATE TABLE durable_operation_executions (
    id TEXT PRIMARY KEY, operation_id TEXT NOT NULL, status TEXT NOT NULL,
    owner TEXT, epoch INTEGER NOT NULL, lease_until INTEGER NOT NULL,
    checkpoint TEXT, result TEXT
  );
`;

const execution = mutateEntity(DurableOperationExecution);
type Command = ReturnType<typeof execution.create> | ReturnType<typeof execution.updateSelection>;
type Execute = (command: Command) => Promise<{ readonly updated: readonly unknown[] }>;

export async function verifyDurableExecutionTransition(a: Execute, b: Execute) {
  const id = 'run-1';
  await a(
    execution.create({
      id,
      operationId: 'Journal.summarize',
      status: 'pending',
      owner: null,
      epoch: 0,
      leaseUntil: 0,
      checkpoint: null,
      result: null,
    }),
  );

  const byId = selection(DurableOperationExecution, row => row.id.eq(id));
  const claim = (owner: string, expectedEpoch: number, now: number) =>
    execution.updateSelection(
      byId
        .and(row => row.status.in(['pending', 'running']))
        .and(row => row.epoch.eq(expectedEpoch))
        .and(row => row.leaseUntil.lte(now))
        .toAst(),
      { owner, status: 'running', epoch: expectedEpoch + 1, leaseUntil: now + 10 },
    );
  const persist = (
    owner: string,
    epoch: number,
    now: number,
    values: { checkpoint: string } | { status: 'completed'; result: string },
  ) =>
    execution.updateSelection(
      byId
        .and(row => row.status.eq('running'))
        .and(row => row.owner.eq(owner))
        .and(row => row.epoch.eq(epoch))
        .and(row => row.leaseUntil.gt(now))
        .toAst(),
      values,
    );

  const outcomes = await Promise.allSettled([
    a(claim('executor-a', 0, 100)),
    b(claim('executor-b', 0, 100)),
  ]);
  const [first, second] = outcomes.map(outcome => {
    if (outcome.status === 'rejected') throw outcome.reason;
    return outcome.value.updated.length;
  });
  assert.deepEqual(
    [first, second].sort((left, right) => left - right),
    [0, 1],
  );
  const owner = first ? 'executor-a' : 'executor-b';
  const original = first ? a : b;
  const recovery = first ? b : a;

  assert.equal(
    (await original(persist(owner, 1, 101, { checkpoint: 'after-fetch' }))).updated.length,
    1,
  );
  assert.equal((await recovery(claim(owner, 1, 109))).updated.length, 0);
  assert.equal(
    (await original(persist(owner, 1, 110, { status: 'completed', result: 'expired' }))).updated
      .length,
    0,
  );

  // Reuse the owner identity on a different connection, as after an executor restart.
  const recovered = await recovery(claim(owner, 1, 110));
  assert.deepEqual(recovered.updated, [
    {
      entityName: 'DurableOperationExecution',
      ref: createEntityRef(DurableOperationExecution, { id }),
      values: {
        id,
        operationId: 'Journal.summarize',
        status: 'running',
        owner,
        epoch: 2,
        leaseUntil: 120,
        checkpoint: 'after-fetch',
        result: null,
      },
    },
  ]);
  assert.equal((await original(persist(owner, 1, 111, { checkpoint: 'stale' }))).updated.length, 0);
  assert.equal(
    (await original(persist(owner, 1, 111, { status: 'completed', result: 'late' }))).updated
      .length,
    0,
  );

  const completed = await recovery(
    persist(owner, 2, 111, { status: 'completed', result: 'recovered' }),
  );
  assert.deepEqual(completed.updated, [
    {
      entityName: 'DurableOperationExecution',
      ref: createEntityRef(DurableOperationExecution, { id }),
      values: {
        id,
        operationId: 'Journal.summarize',
        status: 'completed',
        owner,
        epoch: 2,
        leaseUntil: 120,
        checkpoint: 'after-fetch',
        result: 'recovered',
      },
    },
  ]);
  assert.equal((await a(claim('executor-c', 2, 120))).updated.length, 0);
}
