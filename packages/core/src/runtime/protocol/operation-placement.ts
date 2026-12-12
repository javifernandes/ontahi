import { hasOwn } from '../../value/object.js';

import type { RuntimeTransport } from './transport.js';

export type OperationPlacementDecision<TTransport extends RuntimeTransport = RuntimeTransport> =
  | {
      readonly kind: 'selected';
      readonly operationId: string;
      readonly targetId: string;
      readonly transport: TTransport;
    }
  | {
      readonly kind: 'rejected';
      readonly operationId: string;
      readonly targetId?: string;
      readonly reason: 'operation_unplaced' | 'target_unavailable' | 'incompatible_target';
      readonly message: string;
    };

/**
 * Resolve a route from trusted composition. A selected route still needs receiver admission.
 * The resolver performs no I/O and never retries or selects a fallback.
 */
export const createOperationPlacementResolver = <TTransport extends RuntimeTransport>({
  placements,
  targets,
  defaultTarget,
}: {
  readonly placements: Readonly<Record<string, string>>;
  readonly targets: Readonly<Record<string, TTransport>>;
  readonly defaultTarget?: string;
}) => {
  const targetByOperation = { ...placements };
  const transportByTarget = { ...targets };
  return (
    operationId: string,
    options?: {
      /** Return a diagnostic when the selected target cannot meet the caller's requirements. */
      readonly checkTarget?: (targetId: string) => string | undefined;
    },
  ): OperationPlacementDecision<TTransport> => {
    const targetId = hasOwn(targetByOperation, operationId)
      ? targetByOperation[operationId]
      : defaultTarget;
    if (targetId === undefined)
      return {
        kind: 'rejected',
        operationId,
        reason: 'operation_unplaced',
        message: 'No execution placement configured for the Operation.',
      };
    const transport = hasOwn(transportByTarget, targetId) ? transportByTarget[targetId] : undefined;
    if (!transport)
      return {
        kind: 'rejected',
        operationId,
        targetId,
        reason: 'target_unavailable',
        message: 'The configured execution target is unavailable.',
      };
    const message = options?.checkTarget?.(targetId);
    if (message !== undefined)
      return { kind: 'rejected', operationId, targetId, reason: 'incompatible_target', message };
    return { kind: 'selected', operationId, targetId, transport };
  };
};
