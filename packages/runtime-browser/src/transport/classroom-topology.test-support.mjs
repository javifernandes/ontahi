import { createInMemoryDataGraphRuntime, entity, field, query } from '@ontahi/core';
import { Effect } from 'effect';

const RuntimeInstance = entity('RuntimeInstance', {
  id: field.id(),
  targetId: field.id(),
});
const OperationPlacement = entity('OperationPlacement', {
  id: field.id(),
  targetId: field.id(),
  source: field.string(),
});
const ExecutionTarget = entity('ExecutionTarget', { id: field.id() });
const TargetWithDependencies = ExecutionTarget.hasMany('operations', OperationPlacement, {
  via: 'targetId',
}).hasMany('instances', RuntimeInstance, { via: 'targetId' });
const PlacementWithTarget = OperationPlacement.belongsTo('target', TargetWithDependencies, {
  via: 'targetId',
});

export const createTopologyQueries = ({
  operationIds,
  targetIds,
  placements,
  defaultTarget,
  instances,
}) => {
  const configuredTargets = targetIds.map(id => ({ id }));
  const configuredPlacements = operationIds.map(id => {
    const explicit = Object.hasOwn(placements, id);
    return {
      id,
      targetId: explicit ? placements[id] : defaultTarget,
      source: explicit ? 'explicit' : 'default',
    };
  });
  const read = selection => {
    const runtime = createInMemoryDataGraphRuntime({
      entities: [PlacementWithTarget, TargetWithDependencies, RuntimeInstance],
      dataset: {
        ExecutionTarget: configuredTargets,
        OperationPlacement: configuredPlacements,
        RuntimeInstance: [...instances.values()],
      },
    });
    return Effect.runPromise(runtime.run(selection, undefined));
  };

  return {
    forOperation: id =>
      read(
        query(PlacementWithTarget)
          .where(placement => placement.id.eq(id))
          .include(placement => ({
            target: placement.target.include(target => ({ instances: target.instances })),
          })),
      ),
    forTarget: id =>
      read(
        query(TargetWithDependencies)
          .where(target => target.id.eq(id))
          .include(target => ({
            operations: target.operations.orderBy(operation => operation.id.asc()),
            instances: target.instances,
          })),
      ),
  };
};
