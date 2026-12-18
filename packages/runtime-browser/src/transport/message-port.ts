import { parseRuntimeProtocolResponse, type RuntimeTransport } from '@ontahi/core/runtime/protocol';
import { isJsonValue } from '@ontahi/core/value/json';

type Port = Pick<MessagePort, 'addEventListener' | 'removeEventListener' | 'start' | 'close'> & {
  postMessage(message: unknown): void;
};
type Request = Parameters<RuntimeTransport['request']>[0];
type Response = Awaited<ReturnType<RuntimeTransport['request']>>;
type Pending = {
  readonly settle: (data: unknown) => void;
  readonly fail: (error: unknown) => void;
};

const listen = (port: Port, receive: (data: unknown) => void, disconnect: () => void) => {
  const message = (event: MessageEvent) => {
    if (event.data?.kind === 'disconnect') disconnect();
    else receive(event.data);
  };
  port.addEventListener('message', message);
  port.addEventListener('messageerror', disconnect);
  port.addEventListener('close', disconnect);
  port.start();
  return (notifyPeer: boolean) => {
    port.removeEventListener('message', message);
    port.removeEventListener('messageerror', disconnect);
    port.removeEventListener('close', disconnect);
    try {
      if (notifyPeer) port.postMessage({ kind: 'disconnect' });
    } finally {
      port.close();
    }
  };
};

export const connectMessagePort = (
  port: Port,
  { timeoutMs = 30_000, forwardContext = false } = {},
) => {
  const pending = new Map<number, Pending>();
  let sequence = 0;
  let closed = false;
  const close = (notifyPeer: boolean) => {
    if (closed) return;
    closed = true;
    for (const request of pending.values()) request.fail(new Error('MessagePort disconnected'));
    dispose(notifyPeer);
  };
  const dispose = listen(
    port,
    data => {
      const frame = data as { kind?: unknown; exchange?: number; response?: unknown } | null;
      if (frame?.kind === 'reply' && typeof frame.exchange === 'number')
        pending.get(frame.exchange)?.settle(frame.response);
    },
    () => close(false),
  );
  const transport: RuntimeTransport = {
    descriptor: { kind: 'message-port' },
    request: (request, { signal, transportOptions } = {}) =>
      new Promise<Response>((resolve, reject) => {
        if (closed) return reject(new Error('MessagePort disconnected'));
        if (signal?.aborted) return reject(signal.reason);
        if (!isJsonValue(request))
          return reject(new TypeError('Runtime request must be JSON-safe'));
        const exchange = ++sequence;
        const clean = () => {
          pending.delete(exchange);
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
        };
        const fail = (error: unknown) => {
          clean();
          reject(error);
        };
        const abort = () => fail(signal?.reason);
        const timer = setTimeout(() => fail(new Error('MessagePort request timed out')), timeoutMs);
        pending.set(exchange, {
          fail,
          settle: value => {
            const parsed = parseRuntimeProtocolResponse(value, request);
            if (!parsed.success) return fail(new Error(parsed.error.error.message));
            clean();
            resolve(parsed.response);
          },
        });
        signal?.addEventListener('abort', abort, { once: true });
        try {
          port.postMessage({
            kind: 'request',
            exchange,
            request,
            ...(forwardContext ? { context: transportOptions } : {}),
          });
        } catch (error) {
          fail(error);
        }
      }),
  };
  return { transport, close: () => close(true) };
};

export const serveMessagePort = (
  port: Port,
  dispatch: RuntimeTransport['request'],
  onClose?: () => void,
  { forwardContext = false } = {},
) => {
  let closed = false;
  const close = (notifyPeer: boolean) => {
    if (closed) return;
    closed = true;
    try {
      dispose(notifyPeer);
    } finally {
      onClose?.();
    }
  };
  const dispose = listen(
    port,
    async data => {
      const frame = data as {
        kind?: unknown;
        exchange?: number;
        request?: Request;
        context?: unknown;
      } | null;
      if (frame?.kind !== 'request' || !Number.isSafeInteger(frame.exchange) || !frame.request)
        return;
      try {
        const response = forwardContext
          ? await dispatch(frame.request, { transportOptions: frame.context })
          : await dispatch(frame.request);
        if (!closed) port.postMessage({ kind: 'reply', exchange: frame.exchange, response });
      } catch {
        close(true);
      }
    },
    () => close(false),
  );
  return () => close(true);
};
