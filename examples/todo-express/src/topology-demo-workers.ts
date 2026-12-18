import { topology, type TopologyTarget } from '@ontahi/core/runtime/protocol';
import type { CommittedMutationDelivery } from '@ontahi/core/runtime/server';
import { nodeWorker } from '@ontahi/runtime-browser/node';

const entry = new URL('./topology-demo-worker.mjs', import.meta.url);

const worker = (receiveGraphCommit: CommittedMutationDelivery) =>
  nodeWorker({
    entry,
    execArgv: [],
    forwardContext: true,
    timeoutMs: 75_000,
    onStart: worker =>
      worker.on('message', message => {
        if (message?.kind === 'todo-graph-commit') receiveGraphCommit(message.commit);
      }),
  });

export const composeTodoTopology = ({
  backend,
  operationIds,
  graphStorage,
  workers,
  receiveGraphCommit,
}: {
  readonly backend: TopologyTarget;
  readonly operationIds: readonly string[];
  readonly graphStorage: { readonly kind: string };
  readonly workers: boolean;
  readonly receiveGraphCommit: CommittedMutationDelivery;
}) => {
  if (workers) {
    const postgres = graphStorage;
    if (postgres.kind !== 'postgres') throw new Error('The Todo workers require PostgreSQL.');
    return topology({
      storages: { 'todo-graph': postgres },
      targets: {
        'todo-backend': backend,
        'todo-writes': worker(receiveGraphCommit),
        'todo-suggestions': worker(receiveGraphCommit),
      },
      defaultTarget: 'todo-backend',
      operationIds,
      placements: {
        'TodoItem.addItem': 'todo-writes',
        'TodoList.suggestNextItem': 'todo-suggestions',
      },
    });
  }

  return topology({
    storages: { 'todo-graph': graphStorage },
    targets: { 'todo-backend': backend },
    operationIds,
  });
};
