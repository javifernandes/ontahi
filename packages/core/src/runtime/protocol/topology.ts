import type { JsonValue } from '../../value/json.js';
import { hasOwn, isRecord } from '../../value/object.js';

import {
  isRuntimeProtocolError,
  isRuntimeProtocolPlacementDecision,
  RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY,
  runtimeProtocolError,
  type RuntimeProtocolPlacementDecision,
  type RuntimeProtocolRequestEnvelope,
} from './envelope.js';
import {
  createOperationPlacementResolver,
  type OperationPlacementDecision,
} from './operation-placement.js';
import { operationRuntimeProtocolFamily } from './operation.js';
import { createRuntimeProtocolRegistry } from './registry.js';
import {
  createRuntimeProtocolExchange,
  type RuntimeTransport,
  type RuntimeTransportRequestOptions,
} from './transport.js';

const authorizePlacementWithSignal = async (
  authorize: () => Promise<boolean>,
  signal?: AbortSignal,
): Promise<boolean> => {
  if (!signal) return authorize();
  let abort: (() => void) | undefined;
  const canceled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([canceled, authorize()]);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
  }
};

const operationRegistry = createRuntimeProtocolRegistry([operationRuntimeProtocolFamily]);

export type TopologyTargetMount = {
  readonly transport: RuntimeTransport;
  readonly close?: () => void | Promise<void>;
};

export type TopologyTarget = {
  readonly start: () => TopologyTargetMount | Promise<TopologyTargetMount>;
};

export const externalTarget = (transport: RuntimeTransport): TopologyTarget => ({
  start: () => ({ transport }),
});

export const inProcess = ({
  receiver,
}: {
  readonly receiver: RuntimeTransport['request'];
}): TopologyTarget => externalTarget({ descriptor: { kind: 'in-process' }, request: receiver });

export const topology = ({
  targets,
  placements,
  defaultTarget,
}: {
  readonly targets: Readonly<Record<string, TopologyTarget>>;
  readonly placements: Readonly<Record<string, string>>;
  readonly defaultTarget?: string;
}) => {
  const configuredTargets = { ...targets };
  const configuredPlacements = { ...placements };
  const referencedTargets = new Set(Object.values(configuredPlacements));
  if (defaultTarget !== undefined) referencedTargets.add(defaultTarget);
  for (const id of referencedTargets) {
    if (!hasOwn(configuredTargets, id)) throw new Error(`Unknown topology target "${id}".`);
  }

  return {
    start: async ({
      checkTarget,
      onRoute,
      authorizePlacement,
      reportError,
    }: {
      readonly checkTarget?: (operationId: string, targetId: string) => string | undefined;
      /** Opt in from trusted host composition and authorize disclosure for this invocation. */
      readonly authorizePlacement?: (
        request: RuntimeProtocolRequestEnvelope,
        options?: RuntimeTransportRequestOptions,
      ) => boolean | Promise<boolean>;
      readonly reportError?: (error: unknown, request: RuntimeProtocolRequestEnvelope) => void;
      readonly onRoute?: (requestId: string, decision: OperationPlacementDecision) => void;
    } = {}) => {
      const mounted: [string, TopologyTargetMount][] = [];
      const release = async () => {
        const failures: unknown[] = [];
        for (const [, mount] of mounted.reverse()) {
          try {
            await mount.close?.();
          } catch (error) {
            failures.push(error);
          }
        }
        if (failures.length) throw new AggregateError(failures, 'Topology teardown failed.');
      };
      try {
        for (const [id, target] of Object.entries(configuredTargets))
          mounted.push([id, await target.start()]);
      } catch (error) {
        try {
          await release();
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], 'Topology startup and teardown failed.');
        }
        throw error;
      }
      let closing: Promise<void> | undefined;
      const resolve = createOperationPlacementResolver({
        placements: configuredPlacements,
        targets: Object.fromEntries(mounted.map(([id, mount]) => [id, mount.transport])),
        defaultTarget,
      });
      const transport: RuntimeTransport = {
        request: async (request, options) => {
          if (closing)
            return runtimeProtocolError('dispatch_unavailable', 'Topology is closed.', request);
          const parsed = operationRegistry.parseRequest(request);
          if (!parsed.success) return parsed.error;
          if (parsed.request.body.kind !== 'invoke')
            return runtimeProtocolError(
              'invalid_family_request',
              'Expected an Operation invocation.',
              request,
            );
          const { operationId } = parsed.request.body;
          const route = resolve(operationId, { checkTarget: id => checkTarget?.(operationId, id) });
          onRoute?.(request.id, route);
          if (route.kind === 'rejected')
            return runtimeProtocolError('dispatch_unavailable', route.message, request);
          const requested = request.accepts?.includes(
            RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY,
          );
          const signal = options?.signal;
          signal?.throwIfAborted();
          const allowed =
            requested && authorizePlacement
              ? await authorizePlacementWithSignal(async () => {
                  try {
                    return await authorizePlacement(request, options);
                  } catch (error) {
                    if (!signal?.aborted) reportError?.(error, request);
                    return false;
                  }
                }, signal)
              : false;
          const receiverRequest =
            requested && !allowed
              ? {
                  ...request,
                  accepts: request.accepts?.filter(
                    capability => capability !== RUNTIME_PROTOCOL_EXECUTION_PLACEMENT_CAPABILITY,
                  ),
                }
              : request;
          signal?.throwIfAborted();
          const response = await route.transport.request(receiverRequest, options);
          if (isRuntimeProtocolError(response)) return response;
          const { metadata, ...envelope } = response;
          const placement = metadata?.placement;
          const execution = metadata?.committedMutations
            ? {
                committedMutations: metadata.committedMutations,
                ...(metadata.mutationCommitId === undefined
                  ? {}
                  : { mutationCommitId: metadata.mutationCommitId }),
              }
            : undefined;
          if (!allowed) {
            if (!placement) return response;
            return execution ? { ...envelope, metadata: execution } : envelope;
          }
          const body = response.body;
          const outcome = isRecord(body) && isRecord(body.result) ? body.result.ok : undefined;
          const decision: RuntimeProtocolPlacementDecision = {
            requestId: request.id,
            operationId,
            source: hasOwn(configuredPlacements, operationId) ? 'explicit' : 'default',
            targetId: route.targetId,
            ...(route.transport.descriptor ? { transport: route.transport.descriptor.kind } : {}),
            ...(placement?.observedRuntimeId
              ? { observedRuntimeId: placement.observedRuntimeId }
              : {}),
            outcome:
              outcome === true
                ? 'completed'
                : outcome === false
                  ? 'operation-failed'
                  : 'response-received',
          };
          const decisions = [decision, ...(placement?.decisions ?? [])]
            .filter(isRuntimeProtocolPlacementDecision)
            .slice(0, 32);
          if (!decisions.length) return execution ? { ...envelope, metadata: execution } : envelope;
          return {
            ...envelope,
            metadata: execution
              ? { ...execution, placement: { decisions } }
              : { placement: { decisions } },
          };
        },
      };
      const exchange = createRuntimeProtocolExchange({ transport });
      return {
        transport,
        invoke: (operationId: string, input: JsonValue, options?: RuntimeTransportRequestOptions) =>
          exchange(
            { family: 'operation', body: { version: 1, kind: 'invoke', operationId, input } },
            options,
          ),
        close: () => (closing ??= Promise.resolve().then(release)),
      };
    },
  };
};
