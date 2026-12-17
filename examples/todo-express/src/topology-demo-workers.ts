import { topology, type TopologyTarget } from '@ontahi/core/runtime/protocol';
import { nodeWorker } from '@ontahi/runtime-browser/node';

const entry = new URL('./topology-demo-worker.mjs', import.meta.url);

const worker = () => nodeWorker({ entry, execArgv: [], forwardContext: true });

export const composeTodoTopology = ({
  backend,
  operationIds,
  graphStorage,
  workers,
}: {
  readonly backend: TopologyTarget;
  readonly operationIds: readonly string[];
  readonly graphStorage: { readonly kind: string };
  readonly workers: boolean;
}) => {
  if (workers) {
    const postgres = graphStorage;
    if (postgres.kind !== 'postgres') throw new Error('The Todo workers require PostgreSQL.');
    return topology({
      storages: { 'todo-graph': postgres },
      targets: {
        'todo-backend': backend,
        'todo-writes': worker(),
        'todo-suggestions': worker(),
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
