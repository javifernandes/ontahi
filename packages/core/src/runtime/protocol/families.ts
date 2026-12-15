import { runtimeActivityProtocolFamily } from './activity.js';
import { dataGraphRuntimeProtocolFamilies } from './data-graph.js';
import { durableOperationRuntimeProtocolFamily } from './durable-operation.js';
import { modelCommandRuntimeProtocolFamily } from './model-command.js';
import { operationRuntimeProtocolFamily } from './operation.js';
import { runtimeTopologyProtocolFamily } from './topology-inspection.js';
import { runtimeVariantsProtocolFamily } from './variants.js';

export const runtimeProtocolFamilies = [
  operationRuntimeProtocolFamily,
  durableOperationRuntimeProtocolFamily,
  ...dataGraphRuntimeProtocolFamilies,
  modelCommandRuntimeProtocolFamily,
  runtimeVariantsProtocolFamily,
  runtimeActivityProtocolFamily,
  runtimeTopologyProtocolFamily,
] as const;

export type RuntimeProtocolFamily = (typeof runtimeProtocolFamilies)[number]['name'];

export const runtimeProtocolFamilyNames = runtimeProtocolFamilies.map(
  family => family.name,
) as readonly RuntimeProtocolFamily[];

const runtimeProtocolFamilyNameSet = new Set<string>(runtimeProtocolFamilyNames);

export const isRuntimeProtocolFamily = (value: unknown): value is RuntimeProtocolFamily =>
  typeof value === 'string' && runtimeProtocolFamilyNameSet.has(value);
