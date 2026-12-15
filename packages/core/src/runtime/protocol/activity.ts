import { isJsonValue, type JsonValue } from '../../value/json.js';
import { isRecord } from '../../value/object.js';

import { defineRuntimeProtocolFamily } from './registry.js';

export const runtimeActivityInspectRequest = { version: 1, kind: 'inspect' } as const;

export type RuntimeActivityExecution = {
  readonly id: string;
  readonly operationId: string;
  readonly status: 'waiting' | 'running' | 'completed' | 'failed';
  readonly durationMs?: number;
  readonly input?: JsonValue;
  readonly response?: JsonValue;
};

export type RuntimeActivitySnapshot = {
  readonly kind: 'activity-snapshot';
  readonly runtimeId: string;
  readonly taskCapabilities?: readonly string[];
  readonly executions: readonly RuntimeActivityExecution[];
};

export const runtimeActivityProtocolFamily = defineRuntimeProtocolFamily({
  name: 'runtime.activity',
  parseRequest: value =>
    isRecord(value) &&
    value.version === 1 &&
    value.kind === 'inspect' &&
    Object.keys(value).length === 2
      ? { success: true, request: runtimeActivityInspectRequest }
      : {
          success: false,
          error: { code: 'invalid_request', message: 'Expected a v1 runtime activity request.' },
        },
});

const isExecution = (value: unknown): value is RuntimeActivityExecution =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.operationId === 'string' &&
  (value.durationMs === undefined ||
    (typeof value.durationMs === 'number' &&
      Number.isFinite(value.durationMs) &&
      value.durationMs >= 0)) &&
  (value.input === undefined || isJsonValue(value.input)) &&
  (value.response === undefined || isJsonValue(value.response)) &&
  (value.status === 'waiting' ||
    value.status === 'running' ||
    value.status === 'completed' ||
    value.status === 'failed');

export const parseRuntimeActivitySnapshot = (value: unknown): RuntimeActivitySnapshot | undefined =>
  isRecord(value) &&
  value.kind === 'activity-snapshot' &&
  typeof value.runtimeId === 'string' &&
  (value.taskCapabilities === undefined ||
    (Array.isArray(value.taskCapabilities) &&
      Array.from(value.taskCapabilities).every(item => typeof item === 'string'))) &&
  Array.isArray(value.executions) &&
  value.executions.every(isExecution)
    ? {
        kind: value.kind,
        runtimeId: value.runtimeId,
        ...(value.taskCapabilities === undefined
          ? {}
          : { taskCapabilities: value.taskCapabilities }),
        executions: value.executions,
      }
    : undefined;
