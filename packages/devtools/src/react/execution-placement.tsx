import type { DiagnosticProtocolEnvelope } from '../diagnostics.js';

import { styles } from './devtools-styles.js';

export const ExecutionPlacement = ({
  placement,
}: {
  readonly placement?: NonNullable<DiagnosticProtocolEnvelope['metadata']>['placement'];
}) => {
  const decisions = placement?.decisions ?? [];
  if (!decisions.length && !placement?.observedRuntimeId) return null;
  return (
    <section style={styles.placementSection} aria-label='Execution placement'>
      <h4 style={styles.payloadTitle}>Execution placement</h4>
      {placement?.observedRuntimeId ? (
        <div style={styles.placementMeta}>Runtime {placement.observedRuntimeId}</div>
      ) : null}
      <ul style={styles.placementList}>
        {decisions.map(
          ({ requestId, operationId, source, targetId, transport, observedRuntimeId, outcome }) => (
            <li key={requestId} style={styles.placementRow}>
              <strong style={styles.placementOperation}>{operationId}</strong>
              <div style={styles.placementMeta}>
                <span>
                  {source === 'default' ? 'Default' : 'Explicit'} → {targetId}
                </span>
                {transport ? <span>{transport}</span> : null}
                <span>
                  {outcome === 'completed'
                    ? 'Completed'
                    : outcome === 'operation-failed'
                      ? 'Operation failed'
                      : 'Response received'}
                </span>
              </div>
              <div style={styles.placementMeta}>
                {observedRuntimeId ? `Runtime ${observedRuntimeId}` : 'Runtime unobserved'}
              </div>
            </li>
          ),
        )}
      </ul>
    </section>
  );
};
