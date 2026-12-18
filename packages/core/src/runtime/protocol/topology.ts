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
  createRuntimeTopologyHandler,
  type RuntimeTopologyObservationOptions,
} from './topology-inspection.js';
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
  readonly instanceId?: () => string | undefined;
  readonly close?: () => void | Promise<void>;
};

export type TopologyTarget = {
  readonly storage?: string | null;
  readonly start: () => TopologyTargetMount | Promise<TopologyTargetMount>;
};

export const externalTarget = (transport: RuntimeTransport): TopologyTarget => ({
  start: () => ({ transport }),
});

export const inProcess = ({
  receiver,
  instanceId,
  storage,
}: {
  readonly receiver: RuntimeTransport['request'];
  readonly instanceId?: string;
  readonly storage?: string | null;
}): TopologyTarget => ({
  storage,
  start: () => ({
    transport: { descriptor: { kind: 'in-process' }, request: receiver },
    ...(instanceId === undefined ? {} : { instanceId: () => instanceId }),
  }),
});

export const topology = ({
  targets,
  placements = {},
  defaultTarget: configuredDefault,
  operationIds = [],
  storages,
}: {
  readonly targets: Readonly<Record<string, TopologyTarget>>;
  readonly placements?: Readonly<Record<string, string>>;
  readonly defaultTarget?: string;
  readonly operationIds?: readonly string[];
  readonly storages?: Readonly<Record<string, { readonly kind: string }>>;
}) => {
  const targetIds = Object.keys(targets);
  const defaultTarget = configuredDefault ?? (targetIds.length === 1 ? targetIds[0] : undefined);
  const storageIds = Object.keys(storages ?? {});
  const storageByTarget = new Map(
    targetIds.map(id => {
      const selected = targets[id].storage;
      if (selected === undefined && storageIds.length > 1)
        throw new Error(`Topology target "${id}" must select a graph storage.`);
      const storage = selected === null ? undefined : (selected ?? storageIds[0]);
      if (storage && !hasOwn(storages ?? {}, storage))
        throw new Error(`Unknown topology storage "${storage}".`);
      return [id, storage];
    }),
  );
  const declaredStorages =
    storages && Object.entries(storages).map(([id, { kind }]) => ({ id, kind }));
  const configuredTargets = { ...targets };
  const configuredPlacements = { ...placements };
  const referencedTargets = new Set(Object.values(configuredPlacements));
  if (defaultTarget !== undefined) referencedTargets.add(defaultTarget);
  for (const id of referencedTargets) {
    if (!hasOwn(configuredTargets, id)) throw new Error(`Unknown topology target "${id}".`);
  }

  const assignments = new Map<string, { id: string; source: 'explicit' | 'default' }[]>(
    Object.keys(configuredTargets).map(id => [id, []]),
  );
  for (const id of new Set([...Object.keys(configuredPlacements), ...operationIds])) {
    const explicit = hasOwn(configuredPlacements, id);
    const targetId = explicit ? configuredPlacements[id] : defaultTarget;
    if (targetId !== undefined)
      assignments.get(targetId)?.push({ id, source: explicit ? 'explicit' : 'default' });
  }

  return {
    inspection: <TContext>({ authorize, observe }: RuntimeTopologyObservationOptions<TContext>) =>
      createRuntimeTopologyHandler({
        authorize,
        inspect: async (context, options) => {
          const observed = await observe?.(context, options);
          const targets = Array.from(assignments, ([id, operations]) => ({
            id,
            operations,
            instances:
              observed?.instancesByTarget && hasOwn(observed.instancesByTarget, id)
                ? observed.instancesByTarget[id]
                : [],
          }));
          const instanceIds = new Set(
            targets.flatMap(target => target.instances.map(instance => instance.id)),
          );
          const connections = observed?.connections?.filter(edge =>
            instanceIds.has(edge.instanceId),
          );
          return {
            kind: 'topology-snapshot',
            targets,
            ...(observed?.runtimeConnections === undefined
              ? {}
              : {
                  runtimeConnections: observed.runtimeConnections.filter(
                    edge =>
                      instanceIds.has(edge.fromInstanceId) && instanceIds.has(edge.toInstanceId),
                  ),
                }),
            ...(declaredStorages
              ? {
                  storages: declaredStorages,
                  storageBindings: targets.flatMap(target => {
                    const storageId = storageByTarget.get(target.id);
                    return storageId === undefined
                      ? []
                      : target.instances.map(instance => ({
                          instanceId: instance.id,
                          storageId,
                          role: 'graph' as const,
                        }));
                  }),
                }
              : {
                  ...(observed?.storages === undefined ? {} : { storages: observed.storages }),
                  ...(observed?.storageBindings === undefined
                    ? {}
                    : { storageBindings: observed.storageBindings }),
                }),
            ...(connections === undefined ? {} : { connections }),
            ...(observed?.viewerClientId === undefined
              ? {}
              : { viewerClientId: observed.viewerClientId }),
          };
        },
      }),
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
        instances: () =>
          Object.fromEntries(
            mounted.map(([target, mount]) => {
              const id = mount.instanceId?.();
              return [target, id === undefined ? [] : [{ id }]];
            }),
          ),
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
