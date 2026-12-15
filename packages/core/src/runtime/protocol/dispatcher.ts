import { isJsonValue } from '../../value/json.js';

import {
  createRuntimeProtocolResponse,
  RUNTIME_PROTOCOL_COMMITTED_MUTATIONS_CAPABILITY,
  RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY,
  type RuntimeProtocolPlacementMetadata,
  type RuntimeProtocolResponseMetadata,
  runtimeProtocolError,
  type RuntimeProtocolExecutionMetadata,
  type RuntimeProtocolError,
  type RuntimeProtocolResponseEnvelope,
} from './envelope.js';
import { runtimeProtocolFamilies } from './families.js';
import {
  createRuntimeProtocolRegistry,
  type RuntimeProtocolRegisteredRequest,
} from './registry.js';

type RegisteredRequest = RuntimeProtocolRegisteredRequest<typeof runtimeProtocolFamilies>;
type RegisteredFamily = RegisteredRequest['family'];
type RegisteredRequestFor<TFamily extends RegisteredFamily> = Extract<
  RegisteredRequest,
  { readonly family: TFamily }
>;

export type RuntimeProtocolFamilyHandler<TRequest, TContext> = (
  request: TRequest,
  context: TContext,
  options: RuntimeProtocolDispatchOptions,
) => unknown | PromiseLike<unknown>;

const runtimeProtocolHandlerResult = Symbol('ontahi.runtimeProtocol.handlerResult');

export type RuntimeProtocolHandlerResult = {
  readonly [runtimeProtocolHandlerResult]: true;
  readonly body: unknown;
  readonly metadata?: RuntimeProtocolResponseMetadata;
};

export const withRuntimeProtocolMetadata = (
  body: unknown,
  metadata?: RuntimeProtocolResponseMetadata,
): RuntimeProtocolHandlerResult => ({
  [runtimeProtocolHandlerResult]: true,
  body,
  ...(metadata === undefined ? {} : { metadata }),
});

const isRuntimeProtocolHandlerResult = (value: unknown): value is RuntimeProtocolHandlerResult =>
  typeof value === 'object' &&
  value !== null &&
  runtimeProtocolHandlerResult in value &&
  value[runtimeProtocolHandlerResult] === true;

export type RuntimeProtocolDispatchOptions = { readonly signal?: AbortSignal };

export type RuntimeProtocolFamilyHandlers<TContext> = {
  readonly [TFamily in RegisteredFamily]?: RuntimeProtocolFamilyHandler<
    RegisteredRequestFor<TFamily>['body'],
    TContext
  >;
};

export type RuntimeProtocolDispatchResult = RuntimeProtocolResponseEnvelope | RuntimeProtocolError;

export type RuntimeProtocolDispatcher<TContext> = (
  request: unknown,
  context: TContext,
  options?: RuntimeProtocolDispatchOptions,
) => Promise<RuntimeProtocolDispatchResult>;

export type RuntimeProtocolDispatchContext<TDispatcher> =
  TDispatcher extends RuntimeProtocolDispatcher<infer TContext> ? TContext : never;

export type CreateRuntimeProtocolDispatcherOptions<TContext> = {
  readonly handlers: RuntimeProtocolFamilyHandlers<TContext>;
  readonly projectMetadata?: (
    metadata: RuntimeProtocolExecutionMetadata,
    request: RegisteredRequest,
    context: TContext,
  ) =>
    | RuntimeProtocolExecutionMetadata
    | undefined
    | PromiseLike<RuntimeProtocolExecutionMetadata | undefined>;
  /** Project placement evidence in the receiver's trusted context. */
  readonly projectPlacement?: (
    placement: RuntimeProtocolPlacementMetadata,
    request: RegisteredRequest,
    context: TContext,
  ) =>
    | RuntimeProtocolPlacementMetadata
    | undefined
    | PromiseLike<RuntimeProtocolPlacementMetadata | undefined>;
  readonly reportError?: (error: unknown, request: RegisteredRequest) => void;
};

type UnknownFamilyHandler<TContext> = RuntimeProtocolFamilyHandler<unknown, TContext>;

const registry = createRuntimeProtocolRegistry(runtimeProtocolFamilies);
const registeredFamilies = new Set<string>(runtimeProtocolFamilies.map(family => family.name));

const createHandlerRegistry = <TContext>(handlers: RuntimeProtocolFamilyHandlers<TContext>) => {
  const handlerByFamily = new Map<string, UnknownFamilyHandler<TContext>>();
  for (const [family, handler] of Object.entries(handlers)) {
    if (!registeredFamilies.has(family)) {
      throw new Error(`Unknown Runtime Protocol handler family ${family}.`);
    }
    if (handler !== undefined && typeof handler !== 'function') {
      throw new TypeError(`Runtime Protocol handler ${family} must be a function.`);
    }
    if (handler) handlerByFamily.set(family, handler as UnknownFamilyHandler<TContext>);
  }
  return handlerByFamily;
};

const familyUnavailable = (request: RegisteredRequest): RuntimeProtocolError =>
  runtimeProtocolError(
    'family_unavailable',
    `Runtime Protocol family ${request.family} is unavailable in this runtime.`,
    { id: request.id, family: request.family },
  );

const dispatchUnavailable = (request: RegisteredRequest): RuntimeProtocolError =>
  runtimeProtocolError(
    'dispatch_unavailable',
    `Runtime Protocol family ${request.family} dispatch is temporarily unavailable.`,
    { id: request.id, family: request.family },
  );

const invalidHandlerResponse = (request: RegisteredRequest): RuntimeProtocolError =>
  runtimeProtocolError(
    'invalid_response',
    `Runtime Protocol family ${request.family} returned a non-portable response.`,
    { id: request.id, family: request.family },
  );

export const createRuntimeProtocolDispatcher = <TContext>(
  options: CreateRuntimeProtocolDispatcherOptions<TContext>,
): RuntimeProtocolDispatcher<TContext> => {
  const handlers = createHandlerRegistry(options.handlers);

  return async (input, context, dispatchOptions = {}) => {
    const parsed = registry.parseRequest(input);
    if (!parsed.success) return parsed.error;

    const request = parsed.request;
    const handler = handlers.get(request.family);
    if (!handler) return familyUnavailable(request);

    let body: unknown;
    let metadata: RuntimeProtocolResponseMetadata | undefined;
    try {
      const handled = await handler(request.body, context, dispatchOptions);
      if (isRuntimeProtocolHandlerResult(handled)) {
        body = handled.body;
        if (
          handled.metadata?.committedMutations &&
          request.accepts?.includes(RUNTIME_PROTOCOL_COMMITTED_MUTATIONS_CAPABILITY)
        ) {
          metadata = await options.projectMetadata?.(
            {
              committedMutations: handled.metadata.committedMutations,
              ...(handled.metadata.mutationCommitId === undefined
                ? {}
                : { mutationCommitId: handled.metadata.mutationCommitId }),
            },
            request,
            context,
          );
        }
        if (
          request.family === 'operation' &&
          handled.metadata?.placement &&
          request.accepts?.includes(RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY) &&
          options.projectPlacement
        ) {
          try {
            const placement = await options.projectPlacement(
              handled.metadata.placement,
              request,
              context,
            );
            if (placement) metadata = { ...metadata, placement };
          } catch (error) {
            options.reportError?.(error, request);
          }
        }
      } else {
        body = handled;
      }
    } catch (error) {
      options.reportError?.(error, request);
      return dispatchUnavailable(request);
    }

    if (!isJsonValue(body)) {
      options.reportError?.(
        new TypeError(`Runtime Protocol family ${request.family} response must be JSON-safe.`),
        request,
      );
      return invalidHandlerResponse(request);
    }

    try {
      return createRuntimeProtocolResponse(request, body, metadata);
    } catch (error) {
      options.reportError?.(error, request);
      return invalidHandlerResponse(request);
    }
  };
};
