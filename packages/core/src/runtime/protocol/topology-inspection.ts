import { z } from 'zod';

import { isRecord } from '../../value/object.js';

import type { RuntimeProtocolDispatchOptions } from './dispatcher.js';
import { defineRuntimeProtocolFamily } from './registry.js';
import { createRuntimeProtocolExchange, type RuntimeTransport } from './transport.js';

const inspectRequest = { version: 1, kind: 'inspect' } as const;

export const runtimeTopologyProtocolFamily = defineRuntimeProtocolFamily({
  name: 'runtime.topology',
  parseRequest: value =>
    isRecord(value) &&
    value.version === 1 &&
    value.kind === 'inspect' &&
    Object.keys(value).length === 2
      ? { success: true, request: inspectRequest }
      : {
          success: false,
          error: { code: 'invalid_request', message: 'Expected a v1 runtime topology request.' },
        },
});

const id = z.string().min(1).max(256);
const target = z.object({
  id,
  instances: z.array(z.object({ id })),
  operations: z.array(z.object({ id, source: z.enum(['explicit', 'default']) })),
});
const snapshot = z.object({
  kind: z.literal('topology-snapshot'),
  targets: z.array(target),
  storages: z.array(z.object({ id, kind: id })).optional(),
  storageBindings: z
    .array(z.object({ instanceId: id, storageId: id, role: z.literal('graph') }))
    .optional(),
  viewerClientId: id.optional(),
  runtimeConnections: z
    .array(z.object({ fromInstanceId: id, toInstanceId: id, transport: z.literal('message-port') }))
    .optional(),
  connections: z
    .array(
      z.object({
        clientId: id,
        instanceId: id,
        transport: z.enum(['in-process', 'message-port', 'http']),
      }),
    )
    .optional(),
});
const result = z.discriminatedUnion('kind', [
  snapshot,
  z.object({ kind: z.literal('topology-denied') }),
]);

export type RuntimeTopologySnapshot = z.infer<typeof snapshot>;
export type RuntimeTopologyInspection = z.infer<typeof result>;

export type RuntimeTopologyObservation = Pick<
  RuntimeTopologySnapshot,
  'viewerClientId' | 'connections' | 'storages' | 'storageBindings' | 'runtimeConnections'
> & {
  readonly instancesByTarget?: Readonly<
    Record<string, RuntimeTopologySnapshot['targets'][number]['instances']>
  >;
};

export type RuntimeTopologyObservationOptions<TContext> = {
  readonly authorize: (
    context: TContext,
    options: RuntimeProtocolDispatchOptions,
  ) => boolean | PromiseLike<boolean>;
  readonly observe?: (
    context: TContext,
    options: RuntimeProtocolDispatchOptions,
  ) => RuntimeTopologyObservation | PromiseLike<RuntimeTopologyObservation>;
};

/** The host supplies trusted request context and an authority-scoped projection. */
export const createRuntimeTopologyHandler =
  <TContext>({
    authorize,
    inspect,
  }: {
    readonly authorize: (
      context: TContext,
      options: RuntimeProtocolDispatchOptions,
    ) => boolean | PromiseLike<boolean>;
    readonly inspect: (
      context: TContext,
      options: RuntimeProtocolDispatchOptions,
    ) => RuntimeTopologySnapshot | PromiseLike<RuntimeTopologySnapshot>;
  }) =>
  async (
    _request: typeof inspectRequest,
    context: TContext,
    options: RuntimeProtocolDispatchOptions,
  ) => {
    options.signal?.throwIfAborted();
    if ((await authorize(context, options)) !== true) return { kind: 'topology-denied' } as const;
    options.signal?.throwIfAborted();
    const visible = snapshot.parse(await inspect(context, options));
    if (!visible.storageBindings) return visible;
    const instances = new Set(
      visible.targets.flatMap(target => target.instances.map(instance => instance.id)),
    );
    const storages = new Set(visible.storages?.map(storage => storage.id));
    return {
      ...visible,
      storageBindings: visible.storageBindings.filter(
        binding => instances.has(binding.instanceId) && storages.has(binding.storageId),
      ),
    };
  };

export const createRuntimeTopologyClient = (transport: RuntimeTransport) => {
  const exchange = createRuntimeProtocolExchange({ transport });
  return {
    inspect: async ({
      signal,
    }: { readonly signal?: AbortSignal } = {}): Promise<RuntimeTopologyInspection> => {
      const parsed = result.safeParse(
        await exchange({ family: 'runtime.topology', body: inspectRequest }, { signal }),
      );
      if (!parsed.success) throw new Error('Invalid runtime topology response.');
      return parsed.data;
    },
  };
};
