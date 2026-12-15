import { expect, expectTypeOf, it } from 'vitest';

import {
  parseRuntimeActivitySnapshot,
  runtimeActivityProtocolFamily,
  type RuntimeActivitySnapshot,
} from './activity.js';

it('accepts only the v1 inspect request shape', () => {
  expect(runtimeActivityProtocolFamily.parseRequest({ version: 1, kind: 'inspect' })).toMatchObject(
    { success: true },
  );
  for (const request of [
    null,
    { version: 2, kind: 'inspect' },
    { version: 1, kind: 'inspect', extra: true },
  ]) {
    expect(runtimeActivityProtocolFamily.parseRequest(request)).toMatchObject({
      success: false,
      error: { code: 'invalid_request' },
    });
  }
});

it('validates execution durations, status and JSON payloads from the transport', () => {
  const execution = {
    id: 'run-1',
    operationId: 'Journal.write',
    status: 'completed',
    durationMs: 0,
    input: {},
    response: null,
  };
  const snapshot = { kind: 'activity-snapshot', runtimeId: 'worker', executions: [execution] };
  expect(parseRuntimeActivitySnapshot(snapshot)).toEqual(snapshot);
  for (const patch of [
    { durationMs: -1 },
    { durationMs: Infinity },
    { durationMs: '2' },
    { status: 'unknown' },
    { input: () => null },
    { response: new Date() },
  ]) {
    expect(
      parseRuntimeActivitySnapshot({ ...snapshot, executions: [{ ...execution, ...patch }] }),
    ).toBeUndefined();
  }
});

it('retains advertised Task capabilities and rejects malformed capability lists', () => {
  const snapshot = {
    kind: 'activity-snapshot',
    runtimeId: 'worker',
    taskCapabilities: ['durable-timers', 'ordered-task-observation'],
    executions: [],
  };
  expect(parseRuntimeActivitySnapshot(snapshot)).toEqual(snapshot);
  expect(
    parseRuntimeActivitySnapshot({ ...snapshot, taskCapabilities: ['durable-timers', 1] }),
  ).toBeUndefined();
});

it('retains the string-list contract and rejects sparse capability lists', () => {
  expectTypeOf<RuntimeActivitySnapshot['taskCapabilities']>().toEqualTypeOf<
    readonly string[] | undefined
  >();
  const snapshot = { kind: 'activity-snapshot', runtimeId: 'worker', executions: [] };
  expect(parseRuntimeActivitySnapshot({ ...snapshot, taskCapabilities: Array(1) })).toBeUndefined();
  expect(
    parseRuntimeActivitySnapshot({ ...snapshot, taskCapabilities: [] })?.taskCapabilities,
  ).toEqual([]);
});
