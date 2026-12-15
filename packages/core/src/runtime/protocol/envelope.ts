import { cloneJson, isJsonValue, type JsonValue } from '../../value/json.js';
import { isRecord } from '../../value/object.js';
import { isCommittedMutationSet, type CommittedMutationSet } from '../mutation/impact.js';

export const RUNTIME_PROTOCOL_NAME = 'ontahi.runtime' as const;
export const RUNTIME_PROTOCOL_VERSION = 1 as const;

export const RUNTIME_PROTOCOL_COMMITTED_MUTATIONS_CAPABILITY = 'committed-mutations.v1' as const;

export const RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY = 'execution-placement.v1' as const;

export type RuntimeProtocolResponseCapability = string;

export type RuntimeProtocolExecutionMetadata = {
  readonly committedMutations: CommittedMutationSet;
  readonly mutationCommitId?: string;
};

export type RuntimeProtocolPlacementDecision = {
  readonly requestId: string;
  readonly operationId: string;
  readonly source: 'explicit' | 'default';
  readonly targetId: string;
  readonly transport?: string;
  readonly observedRuntimeId?: string;
  readonly outcome: 'completed' | 'operation-failed' | 'response-received';
};

export type RuntimeProtocolPlacementMetadata = {
  readonly observedRuntimeId?: string;
  readonly decisions?: readonly RuntimeProtocolPlacementDecision[];
};

export type RuntimeProtocolResponseMetadata =
  | (RuntimeProtocolExecutionMetadata & { readonly placement?: RuntimeProtocolPlacementMetadata })
  | {
      readonly committedMutations?: never;
      readonly mutationCommitId?: never;
      readonly placement: RuntimeProtocolPlacementMetadata;
    };

export type RuntimeProtocolRequestEnvelope<TFamily extends string = string, TBody = JsonValue> = {
  readonly protocol: typeof RUNTIME_PROTOCOL_NAME;
  readonly version: typeof RUNTIME_PROTOCOL_VERSION;
  readonly id: string;
  readonly kind: 'request';
  readonly family: TFamily;
  readonly body: TBody;
  readonly accepts?: readonly RuntimeProtocolResponseCapability[];
};

export type RuntimeProtocolResponseEnvelope<TFamily extends string = string, TBody = unknown> = {
  readonly protocol: typeof RUNTIME_PROTOCOL_NAME;
  readonly version: typeof RUNTIME_PROTOCOL_VERSION;
  readonly id: string;
  readonly kind: 'response';
  readonly family: TFamily;
  readonly body: TBody;
  readonly metadata?: RuntimeProtocolResponseMetadata;
};

export type RuntimeProtocolErrorCode =
  | 'invalid_envelope'
  | 'unsupported_version'
  | 'unknown_family'
  | 'family_unavailable'
  | 'invalid_family_request'
  | 'dispatch_unavailable'
  | 'invalid_response';

export type RuntimeProtocolError = {
  readonly protocol: typeof RUNTIME_PROTOCOL_NAME;
  readonly version: typeof RUNTIME_PROTOCOL_VERSION;
  readonly id?: string;
  readonly kind: 'protocol-error';
  readonly family?: string;
  readonly error: {
    readonly code: RuntimeProtocolErrorCode;
    readonly message: string;
    readonly details?: JsonValue;
  };
};

export type RuntimeProtocolRequestEnvelopeParseResult =
  | {
      readonly success: true;
      readonly request: RuntimeProtocolRequestEnvelope;
    }
  | {
      readonly success: false;
      readonly error: RuntimeProtocolError;
    };

export type RuntimeProtocolResponseParseResult =
  | {
      readonly success: true;
      readonly response: RuntimeProtocolResponseEnvelope | RuntimeProtocolError;
    }
  | {
      readonly success: false;
      readonly error: RuntimeProtocolError;
    };

const runtimeProtocolErrorCodes = new Set<RuntimeProtocolErrorCode>([
  'invalid_envelope',
  'unsupported_version',
  'unknown_family',
  'family_unavailable',
  'invalid_family_request',
  'dispatch_unavailable',
  'invalid_response',
]);

const requestKeys = new Set(['protocol', 'version', 'id', 'kind', 'family', 'body', 'accepts']);
const responseKeys = new Set(['protocol', 'version', 'id', 'kind', 'family', 'body', 'metadata']);
const protocolErrorKeys = new Set(['protocol', 'version', 'id', 'kind', 'family', 'error']);
const protocolErrorDetailKeys = new Set(['code', 'message', 'details']);

const hasOnlyKeys = (record: Record<string, unknown>, keys: ReadonlySet<string>) =>
  Object.keys(record).every(key => keys.has(key));

const isRequestId = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 256;

const isResponseCapability = (value: unknown): value is RuntimeProtocolResponseCapability =>
  typeof value === 'string' &&
  value.length <= 128 &&
  /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/.test(value);

const isAcceptedResponseCapabilities = (
  value: unknown,
): value is readonly RuntimeProtocolResponseCapability[] | undefined =>
  value === undefined ||
  (Array.isArray(value) &&
    value.every(isResponseCapability) &&
    new Set(value).size === value.length);

const placementKeys = new Set(['observedRuntimeId', 'decisions']);
const decisionKeys = new Set([
  'requestId',
  'operationId',
  'source',
  'targetId',
  'transport',
  'observedRuntimeId',
  'outcome',
]);
export const isRuntimeProtocolPlacementDecision = (
  value: unknown,
): value is RuntimeProtocolPlacementDecision =>
  isRecord(value) &&
  hasOnlyKeys(value, decisionKeys) &&
  isRequestId(value.requestId) &&
  isRequestId(value.operationId) &&
  (value.source === 'explicit' || value.source === 'default') &&
  isRequestId(value.targetId) &&
  (value.transport === undefined || isRequestId(value.transport)) &&
  (value.observedRuntimeId === undefined || isRequestId(value.observedRuntimeId)) &&
  (value.outcome === 'completed' ||
    value.outcome === 'operation-failed' ||
    value.outcome === 'response-received');

const isPlacementMetadata = (value: unknown): value is RuntimeProtocolPlacementMetadata =>
  isRecord(value) &&
  hasOnlyKeys(value, placementKeys) &&
  (value.observedRuntimeId === undefined || isRequestId(value.observedRuntimeId)) &&
  (value.decisions === undefined ||
    (Array.isArray(value.decisions) &&
      value.decisions.length <= 32 &&
      Array.from(value.decisions).every(isRuntimeProtocolPlacementDecision))) &&
  (value.observedRuntimeId !== undefined || value.decisions !== undefined);

const isExecutionMetadata = (value: unknown): value is RuntimeProtocolResponseMetadata =>
  isRecord(value) &&
  Object.keys(value).every(
    key => key === 'committedMutations' || key === 'mutationCommitId' || key === 'placement',
  ) &&
  (value.placement === undefined || isPlacementMetadata(value.placement)) &&
  (value.committedMutations === undefined
    ? value.mutationCommitId === undefined && value.placement !== undefined
    : isCommittedMutationSet(value.committedMutations) &&
      (value.mutationCommitId === undefined || isRequestId(value.mutationCommitId)));

export const isRuntimeProtocolFamilyName = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 128 &&
  /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/.test(value);

type RuntimeProtocolErrorContext = {
  readonly id?: string;
  readonly family?: string;
  readonly details?: JsonValue;
};

export const runtimeProtocolError = (
  code: RuntimeProtocolErrorCode,
  message: string,
  context: RuntimeProtocolErrorContext = {},
): RuntimeProtocolError => {
  if (context.id !== undefined && !isRequestId(context.id)) {
    throw new TypeError('Runtime Protocol error id is invalid.');
  }
  if (context.family !== undefined && !isRuntimeProtocolFamilyName(context.family)) {
    throw new TypeError('Runtime Protocol error family is invalid.');
  }

  return cloneJson({
    protocol: RUNTIME_PROTOCOL_NAME,
    version: RUNTIME_PROTOCOL_VERSION,
    ...(context.id === undefined ? {} : { id: context.id }),
    kind: 'protocol-error',
    ...(context.family === undefined ? {} : { family: context.family }),
    error: {
      code,
      message,
      ...(context.details === undefined ? {} : { details: context.details }),
    },
  });
};

export const isRuntimeProtocolError = (value: unknown): value is RuntimeProtocolError =>
  isRecord(value) &&
  hasOnlyKeys(value, protocolErrorKeys) &&
  value.protocol === RUNTIME_PROTOCOL_NAME &&
  value.version === RUNTIME_PROTOCOL_VERSION &&
  value.kind === 'protocol-error' &&
  (value.id === undefined || isRequestId(value.id)) &&
  (value.family === undefined || isRuntimeProtocolFamilyName(value.family)) &&
  isRecord(value.error) &&
  hasOnlyKeys(value.error, protocolErrorDetailKeys) &&
  typeof value.error.code === 'string' &&
  runtimeProtocolErrorCodes.has(value.error.code as RuntimeProtocolErrorCode) &&
  typeof value.error.message === 'string' &&
  (value.error.details === undefined || isJsonValue(value.error.details)) &&
  isJsonValue(value);

const invalidEnvelope = (
  message: string,
  value?: Record<string, unknown>,
): RuntimeProtocolRequestEnvelopeParseResult => ({
  success: false,
  error: runtimeProtocolError('invalid_envelope', message, {
    ...(value && isRequestId(value.id) ? { id: value.id } : {}),
    ...(value && isRuntimeProtocolFamilyName(value.family) ? { family: value.family } : {}),
  }),
});

export const parseRuntimeProtocolRequestEnvelope = (
  value: unknown,
): RuntimeProtocolRequestEnvelopeParseResult => {
  if (!isRecord(value)) {
    return invalidEnvelope('Runtime Protocol request envelope must be an object.');
  }
  if (value.protocol !== RUNTIME_PROTOCOL_NAME) {
    return invalidEnvelope(`Runtime Protocol name must be "${RUNTIME_PROTOCOL_NAME}".`, value);
  }
  if (value.version !== RUNTIME_PROTOCOL_VERSION) {
    return {
      success: false,
      error: runtimeProtocolError(
        'unsupported_version',
        `Unsupported Runtime Protocol envelope version: ${String(value.version)}.`,
        {
          ...(isRequestId(value.id) ? { id: value.id } : {}),
          ...(isRuntimeProtocolFamilyName(value.family) ? { family: value.family } : {}),
        },
      ),
    };
  }
  if (!hasOnlyKeys(value, requestKeys)) {
    return invalidEnvelope('Runtime Protocol request envelope contains unknown keys.', value);
  }
  if (value.kind !== 'request') {
    return invalidEnvelope('Runtime Protocol request kind must be "request".', value);
  }
  if (!isRequestId(value.id)) {
    return invalidEnvelope(
      'Runtime Protocol request id must be a non-empty string of at most 256 characters.',
      value,
    );
  }
  if (!isRuntimeProtocolFamilyName(value.family)) {
    return invalidEnvelope('Runtime Protocol request family name is invalid.', value);
  }
  if (!isAcceptedResponseCapabilities(value.accepts)) {
    return invalidEnvelope(
      'Runtime Protocol request accepts invalid response metadata capabilities.',
      value,
    );
  }
  if (!isJsonValue(value.body) || !isJsonValue(value)) {
    return invalidEnvelope('Runtime Protocol request envelope must be JSON-safe.', value);
  }

  return {
    success: true,
    request: cloneJson(value) as RuntimeProtocolRequestEnvelope,
  };
};

export const createRuntimeProtocolRequest = <const TFamily extends string, TBody>(input: {
  readonly id: string;
  readonly family: TFamily;
  readonly body: TBody;
  readonly accepts?: readonly RuntimeProtocolResponseCapability[];
}): RuntimeProtocolRequestEnvelope<TFamily, TBody> => {
  const parsed = parseRuntimeProtocolRequestEnvelope({
    protocol: RUNTIME_PROTOCOL_NAME,
    version: RUNTIME_PROTOCOL_VERSION,
    id: input.id,
    kind: 'request',
    family: input.family,
    body: input.body,
    ...(input.accepts === undefined ? {} : { accepts: input.accepts }),
  });
  if (!parsed.success) throw new TypeError(parsed.error.error.message);
  return parsed.request as RuntimeProtocolRequestEnvelope<TFamily, TBody>;
};

export const createRuntimeProtocolResponse = <const TFamily extends string, TBody>(
  request: Pick<RuntimeProtocolRequestEnvelope<TFamily>, 'id' | 'family'>,
  body: TBody,
  metadata?: RuntimeProtocolResponseMetadata,
): RuntimeProtocolResponseEnvelope<TFamily, TBody> => {
  const response = {
    protocol: RUNTIME_PROTOCOL_NAME,
    version: RUNTIME_PROTOCOL_VERSION,
    id: request.id,
    kind: 'response',
    family: request.family,
    body,
    ...(metadata === undefined ? {} : { metadata }),
  } as const;
  if (metadata !== undefined && !isExecutionMetadata(metadata)) {
    throw new TypeError('Runtime Protocol response metadata is invalid.');
  }
  if (!isJsonValue(response)) {
    throw new TypeError('Runtime Protocol response envelope must be JSON-safe.');
  }
  return cloneJson(response);
};

const invalidResponse = <TFamily extends string>(
  request: Pick<RuntimeProtocolRequestEnvelope<TFamily>, 'id' | 'family'>,
  message: string,
): RuntimeProtocolResponseParseResult => ({
  success: false,
  error: runtimeProtocolError('invalid_response', message, {
    id: request.id,
    family: request.family,
  }),
});

export const parseRuntimeProtocolResponse = <TFamily extends string>(
  value: unknown,
  request: Pick<RuntimeProtocolRequestEnvelope<TFamily>, 'id' | 'family'>,
): RuntimeProtocolResponseParseResult => {
  if (isRuntimeProtocolError(value)) {
    if (value.id !== request.id || value.family !== request.family) {
      return invalidResponse(request, 'Runtime Protocol error correlation does not match request.');
    }
    return { success: true, response: cloneJson(value) };
  }
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, responseKeys) ||
    value.protocol !== RUNTIME_PROTOCOL_NAME ||
    value.version !== RUNTIME_PROTOCOL_VERSION ||
    value.kind !== 'response' ||
    value.id !== request.id ||
    value.family !== request.family ||
    !isJsonValue(value.body) ||
    (value.metadata !== undefined && !isExecutionMetadata(value.metadata)) ||
    !isJsonValue(value)
  ) {
    return invalidResponse(request, 'Runtime Protocol response is invalid or mismatched.');
  }

  return {
    success: true,
    response: cloneJson(value) as RuntimeProtocolResponseEnvelope,
  };
};
