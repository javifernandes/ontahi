import { once } from 'node:events';
import { MessageChannel, Worker, parentPort, workerData } from 'node:worker_threads';

import type { RuntimeTransport, TopologyTarget } from '@ontahi/core/runtime/protocol';

import { connectMessagePort, serveMessagePort } from './transport/message-port.js';

const readyKind = 'ontahi.worker.ready';

export const nodeWorker = ({
  entry,
  data,
  onStart,
  startupTimeoutMs = 5000,
}: {
  readonly entry: URL;
  readonly data?: unknown;
  readonly onStart?: (worker: Worker) => void;
  readonly startupTimeoutMs?: number;
}): TopologyTarget => ({
  start: async () => {
    const { port1, port2 } = new MessageChannel();
    const client = connectMessagePort(port1);
    let worker: Worker | undefined;
    const controller = new AbortController();
    try {
      worker = new Worker(entry, { workerData: { port: port2, data }, transferList: [port2] });
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(startupTimeoutMs)]);
      const [ready] = await Promise.race([
        once(worker, 'message', { signal }),
        once(worker, 'exit', { signal }).then(() => {
          throw new Error('Worker exited before its receiver was ready.');
        }),
      ]);
      if (ready?.kind !== readyKind) throw new Error('Worker did not acknowledge its receiver.');
      worker.on('error', client.close);
      worker.once('exit', client.close);
      onStart?.(worker);
      return {
        transport: client.transport,
        close: async () => {
          client.close();
          await worker?.terminate();
        },
      };
    } catch (error) {
      client.close();
      port2.close();
      await worker?.terminate();
      throw error;
    } finally {
      controller.abort();
    }
  },
});

export const nodeWorkerData = <T>() => workerData?.data as T;

export const serveNodeWorker = (receiver: RuntimeTransport['request'], onClose?: () => void) => {
  if (!parentPort || !workerData?.port) throw new Error('No Ontahí worker port was provided.');
  const close = serveMessagePort(workerData.port, receiver);
  if (onClose) workerData.port.once('close', onClose);
  parentPort.postMessage({ kind: readyKind });
  return close;
};
