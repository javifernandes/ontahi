import {
  createRuntimeTopologyClient,
  type RuntimeTopologyInspection,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import { useEffect, useState } from 'react';

import { outcomeColor } from './activity-model.js';
import { styles } from './devtools-styles.js';
import { RuntimeTopologyDiagram, storageKindLabel } from './runtime-topology-diagram.js';

type Inspection = {
  readonly transport: RuntimeTransport;
  readonly revision: number;
  readonly result: RuntimeTopologyInspection | 'error';
};

export const RuntimeTopology = ({ transport }: { readonly transport: RuntimeTransport }) => {
  const [revision, refresh] = useState(0);
  const [selectedId, select] = useState<string>();
  const [showList, setShowList] = useState(false);
  const [settled, setSettled] = useState<Inspection>();
  const inspection =
    settled?.transport === transport && settled.revision === revision ? settled.result : undefined;
  useEffect(() => {
    const controller = new AbortController();
    void createRuntimeTopologyClient(transport)
      .inspect({ signal: controller.signal })
      .then(
        result => {
          if (!controller.signal.aborted) setSettled({ transport, revision, result });
        },
        () => {
          if (!controller.signal.aborted) setSettled({ transport, revision, result: 'error' });
        },
      );
    return () => controller.abort();
  }, [transport, revision]);
  const snapshot =
    inspection && inspection !== 'error' && inspection.kind === 'topology-snapshot'
      ? inspection
      : undefined;
  const targets = snapshot?.targets ?? [];
  const diagram = snapshot?.connections !== undefined && !showList;
  const selected = targets.find(target => target.id === selectedId) ?? targets[0];

  const selectedStorages =
    snapshot?.storages?.filter(storage =>
      snapshot.storageBindings?.some(
        binding =>
          binding.storageId === storage.id &&
          selected?.instances.some(instance => instance.id === binding.instanceId),
      ),
    ) ?? [];

  return (
    <section
      aria-label='Runtime topology'
      style={
        diagram ? { ...styles.workspace, ...styles.topologyDiagramWorkspace } : styles.workspace
      }
    >
      <section aria-label='Execution targets' style={styles.sidebar}>
        <header style={styles.filterBar}>
          {snapshot?.connections !== undefined ? (
            <span role='group' aria-label='Topology view' style={styles.headerActions}>
              <button
                type='button'
                aria-pressed={diagram}
                style={{ ...styles.view, ...(diagram ? styles.activeView : {}) }}
                onClick={() => setShowList(false)}
              >
                Diagram
              </button>
              <button
                type='button'
                aria-pressed={showList}
                style={{ ...styles.view, ...(showList ? styles.activeView : {}) }}
                onClick={() => setShowList(true)}
              >
                Targets
              </button>
            </span>
          ) : (
            <h3 style={{ ...styles.payloadTitle, alignSelf: 'center' }}>Targets</h3>
          )}
          <button
            type='button'
            style={styles.subtleButton}
            onClick={() => refresh(value => value + 1)}
          >
            Refresh
          </button>
        </header>
        {diagram && snapshot ? (
          <RuntimeTopologyDiagram snapshot={snapshot} selectedId={selected?.id} select={select} />
        ) : (
          <ul style={styles.list}>
            {targets.map(target => {
              const count = target.instances.length;
              const active = target === selected;
              return (
                <li key={target.id}>
                  <button
                    type='button'
                    aria-pressed={active}
                    onClick={() => select(target.id)}
                    style={{ ...styles.row, ...(active ? styles.selectedRow : {}) }}
                  >
                    <span
                      aria-hidden='true'
                      style={{
                        ...styles.dot,
                        background: outcomeColor(count ? 'success' : 'pending'),
                      }}
                    />
                    <span style={styles.rowMain}>
                      <span style={styles.rowTitle} title={target.id}>
                        {target.id}
                      </span>
                      <span style={styles.rowMeta}>
                        {count === 0 ? 'Disconnected' : `${count} connected`}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {selected ? (
        <section aria-label='Selected target' style={styles.detail}>
          <header style={styles.detailHeader}>
            <h3 style={styles.detailTitle} title={selected.id}>
              {selected.id}
            </h3>
          </header>
          <div style={styles.topologyDetailBody}>
            <section aria-label='Instances'>
              <h4 style={styles.payloadTitle}>Instances</h4>
              {selected.instances.length ? (
                <ul style={styles.topologyDetailList}>
                  {selected.instances.map(instance => (
                    <li key={instance.id} style={styles.topologyDetailRow}>
                      {instance.id}
                    </li>
                  ))}
                </ul>
              ) : (
                <p style={styles.placementMeta}>No connected instances</p>
              )}
            </section>
            {selectedStorages.length ? (
              <section aria-label='Storage'>
                <h4 style={styles.payloadTitle}>Storage</h4>
                <ul style={styles.topologyDetailList}>
                  {selectedStorages.map(storage => (
                    <li key={storage.id} style={styles.topologyDetailRow}>
                      <span>{storageKindLabel(storage.kind)}</span>
                      <span style={styles.placementMeta}>{storage.id}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <section aria-label='Placements'>
              <h4 style={styles.payloadTitle}>Placements</h4>
              {selected.operations.length ? (
                <>
                  <h5 style={styles.topologyPlacementLabel}>Operations</h5>
                  <ul style={styles.topologyDetailList}>
                    {selected.operations.map(operation => (
                      <li key={operation.id} style={styles.topologyDetailRow}>
                        <span>{operation.id}</span>
                        <span style={styles.placementMeta}>{operation.source}</span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p style={styles.placementMeta}>No placements</p>
              )}
            </section>
          </div>
        </section>
      ) : (
        <div style={styles.empty} role={inspection === 'error' ? 'alert' : 'status'}>
          {inspection === 'error'
            ? 'Runtime topology is unavailable.'
            : !inspection
              ? 'Loading topology…'
              : inspection.kind === 'topology-denied'
                ? 'Topology access denied.'
                : 'No visible targets.'}
        </div>
      )}
    </section>
  );
};
