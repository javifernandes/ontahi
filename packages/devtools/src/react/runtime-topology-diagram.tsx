import type { RuntimeTopologySnapshot } from '@ontahi/core/runtime/protocol';

import { styles } from './devtools-styles.js';
import { RuntimeTopologyChain } from './runtime-topology-chain.js';

export const storageKindLabel = (kind: string) => {
  switch (kind) {
    case 'indexeddb':
      return 'IndexedDB';
    case 'postgres':
      return 'PostgreSQL';
    case 'sqlite':
      return 'SQLite';
    case 'mysql':
      return 'MySQL';
    case 'in-memory':
      return 'In memory';
    default:
      return kind;
  }
};

export const RuntimeTopologyDiagram = ({
  snapshot,
  selectedId,
  select,
}: {
  readonly snapshot: RuntimeTopologySnapshot;
  readonly selectedId?: string;
  readonly select: (id: string) => void;
}) =>
  snapshot.runtimeConnections?.length ? (
    <RuntimeTopologyChain
      snapshot={snapshot}
      selectedId={selectedId}
      select={select}
      storageLabel={storageKindLabel}
    />
  ) : (
    <div role='group' aria-label='Runtime connections' style={styles.topologyDiagram}>
      {snapshot.targets.map(target => (
        <section key={target.id} aria-label={target.id} style={styles.topologyDiagramTarget}>
          {target.instances.length === 0 ? (
            <button
              type='button'
              aria-pressed={selectedId === target.id}
              onClick={() => select(target.id)}
              style={{
                ...styles.topologyNode,
                ...(selectedId === target.id ? styles.selectedRow : {}),
              }}
            >
              <strong>{target.id}</strong>
              <span style={styles.rowMeta}>Disconnected</span>
            </button>
          ) : (
            target.instances.map(instance => {
              const connections =
                snapshot.connections?.filter(edge => edge.instanceId === instance.id) ?? [];
              const boundStorages =
                snapshot.storages?.filter(storage =>
                  snapshot.storageBindings?.some(
                    binding =>
                      binding.instanceId === instance.id && binding.storageId === storage.id,
                  ),
                ) ?? [];
              return (
                <div
                  key={instance.id}
                  style={{
                    ...styles.topologyDiagramRow,
                    ...(boundStorages.length ? styles.topologyStorageDiagramRow : {}),
                  }}
                >
                  <ul style={styles.topologyClients}>
                    {connections.map(({ clientId, transport }, index) => (
                      <li key={clientId} style={styles.topologyClientRow}>
                        <span
                          style={{
                            ...styles.topologyNode,
                            ...(snapshot.viewerClientId === clientId
                              ? styles.topologyViewerNode
                              : {}),
                          }}
                          title={clientId}
                        >
                          <strong>Browser tab</strong>
                          {snapshot.viewerClientId === clientId ? (
                            <span style={styles.topologyViewerLabel}>This tab</span>
                          ) : null}
                          <span style={styles.rowMeta}>{clientId.slice(-8)}</span>
                        </span>
                        <span style={styles.topologyEdge}>
                          <span style={styles.rowMeta}>{transport}</span>
                          <span aria-hidden='true' style={styles.topologyEdgeLine} />
                          {index > 0 ? (
                            <span
                              aria-hidden='true'
                              style={{ ...styles.topologyTrunk, top: 0, bottom: '50%' }}
                            />
                          ) : null}
                          {index < connections.length - 1 ? (
                            <span
                              aria-hidden='true'
                              style={{ ...styles.topologyTrunk, top: '50%', bottom: 0 }}
                            />
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <span aria-hidden='true' style={styles.topologyArrow}>
                    {connections.length ? '⟶' : ''}
                  </span>
                  <button
                    type='button'
                    aria-pressed={selectedId === target.id}
                    onClick={() => select(target.id)}
                    style={{
                      ...styles.topologyNode,
                      ...(selectedId === target.id ? styles.selectedRow : {}),
                    }}
                    title={instance.id}
                  >
                    <strong>{target.id}</strong>
                    <span style={styles.rowMeta}>{instance.id.split(':')[0]}</span>
                  </button>
                  {boundStorages.length ? (
                    <ul aria-label='Bound storages' style={styles.topologyClients}>
                      {boundStorages.map(storage => (
                        <li key={storage.id} style={styles.topologyStorageLink}>
                          <span aria-hidden='true' style={styles.topologyArrow}>
                            ⟶
                          </span>
                          <span style={{ ...styles.topologyNode, ...styles.topologyStorageNode }}>
                            <strong>{storageKindLabel(storage.kind)}</strong>
                            <span style={styles.rowMeta}>{storage.id}</span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              );
            })
          )}
        </section>
      ))}
    </div>
  );
