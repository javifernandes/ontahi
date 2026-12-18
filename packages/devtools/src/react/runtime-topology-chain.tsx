import type { RuntimeTopologySnapshot } from '@ontahi/core/runtime/protocol';
import { useEffect, useRef } from 'react';

import { styles } from './devtools-styles.js';

export const RuntimeTopologyChain = ({
  snapshot,
  selectedId,
  select,
  storageLabel,
}: {
  readonly snapshot: RuntimeTopologySnapshot;
  readonly selectedId?: string;
  readonly select: (id: string) => void;
  readonly storageLabel: (kind: string) => string;
}) => {
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const browser = snapshot.connections?.find(edge => edge.clientId === snapshot.viewerClientId);
  const root = snapshot.targets.find(target =>
    target.instances.some(instance => instance.id === browser?.instanceId),
  );
  const links =
    snapshot.runtimeConnections?.filter(edge => edge.fromInstanceId === browser?.instanceId) ?? [];
  const destinations = snapshot.targets.filter(target =>
    target.instances.some(instance => links.some(edge => edge.toInstanceId === instance.id)),
  );
  const storages = snapshot.storages ?? [];

  useEffect(() => {
    const area = container.current;
    const surface = canvas.current;
    const context = surface?.getContext('2d');
    if (!area || !surface || !context) return;
    const draw = () => {
      const bounds = area.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      surface.width = bounds.width * ratio;
      surface.height = bounds.height * ratio;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const nodes = new Map(
        Array.from(area.querySelectorAll<HTMLElement>('[data-topology-node]'), node => [
          node.dataset.topologyNode,
          node.getBoundingClientRect(),
        ]),
      );
      const edge = (from: string, to: string, color: string, directStorage = false) => {
        const source = nodes.get(from);
        const target = nodes.get(to);
        if (!source || !target) return;
        const x1 = source.right - bounds.left;
        const y1 = source.top + source.height / 2 - bounds.top;
        const x2 = target.left - bounds.left;
        const y2 = target.top + target.height / 2 - bounds.top;
        context.beginPath();
        context.moveTo(x1, y1);
        if (directStorage) {
          const rail = 20;
          context.lineTo(x1 + 12, y1);
          context.lineTo(x1 + 12, rail);
          context.lineTo(x2 - 12, rail);
          context.lineTo(x2 - 12, y2);
          context.lineTo(x2 - 4, y2);
        } else {
          const middle = (x1 + x2) / 2;
          context.bezierCurveTo(middle, y1, middle, y2, x2 - 4, y2);
        }
        context.strokeStyle = color;
        context.lineWidth = 1.5;
        context.stroke();
        context.beginPath();
        context.moveTo(x2, y2);
        context.lineTo(x2 - 6, y2 - 3);
        context.lineTo(x2 - 6, y2 + 3);
        context.closePath();
        context.fillStyle = color;
        context.fill();
      };
      if (browser) edge('viewer', browser.instanceId, '#79bf9a');
      snapshot.runtimeConnections?.forEach(link =>
        edge(link.fromInstanceId, link.toInstanceId, '#79bf9a'),
      );
      snapshot.storageBindings?.forEach(binding =>
        edge(
          binding.instanceId,
          'storage:' + binding.storageId,
          '#d4a369',
          binding.instanceId === browser?.instanceId,
        ),
      );
    };
    const observer = new ResizeObserver(draw);
    observer.observe(area);
    draw();
    return () => observer.disconnect();
  }, [snapshot, browser]);

  const button = (target: RuntimeTopologySnapshot['targets'][number]) => (
    <button
      key={target.id}
      type='button'
      aria-pressed={selectedId === target.id}
      onClick={() => select(target.id)}
      data-topology-node={target.instances[0]?.id}
      style={{ ...styles.topologyNode, ...(selectedId === target.id ? styles.selectedRow : {}) }}
    >
      <strong>{target.id}</strong>
      <span style={styles.rowMeta}>
        {target.instances.map(instance => instance.id.split(':')[0]).join(', ')}
      </span>
      <span style={styles.rowMeta}>{target.operations.length} Operations</span>
    </button>
  );
  return (
    <div role='group' aria-label='Runtime connections' style={styles.topologyDiagram}>
      <div
        ref={container}
        style={{
          position: 'relative',
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          alignItems: 'center',
          gap: 28,
          padding: '42px 0 18px',
        }}
      >
        <canvas
          ref={canvas}
          aria-hidden='true'
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
          }}
        />
        <span
          data-topology-node='viewer'
          style={{ ...styles.topologyNode, ...styles.topologyViewerNode }}
        >
          <strong>Browser tab</strong>
          <span style={styles.topologyViewerLabel}>This tab</span>
          {browser ? (
            <span style={styles.rowMeta}>
              {browser.transport === 'http' ? 'HTTP' : browser.transport}
            </span>
          ) : null}
        </span>
        {root ? button(root) : null}
        <div style={styles.topologyDiagramTarget}>{destinations.map(button)}</div>
        <div style={styles.topologyDiagramTarget}>
          {storages.map(storage => {
            const count =
              snapshot.storageBindings?.filter(binding => binding.storageId === storage.id)
                .length ?? 0;
            return (
              <span
                key={storage.id}
                data-topology-node={'storage:' + storage.id}
                style={{ ...styles.topologyNode, ...styles.topologyStorageNode }}
              >
                <strong>{storageLabel(storage.kind)}</strong>
                <span style={styles.rowMeta}>{storage.id}</span>
                <span style={styles.rowMeta}>{count} runtime bindings</span>
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
};
