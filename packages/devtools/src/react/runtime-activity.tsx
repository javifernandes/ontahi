import {
  createRuntimeProtocolExchange,
  parseRuntimeActivitySnapshot,
  runtimeActivityInspectRequest,
  type RuntimeActivitySnapshot,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import { useEffect, useRef, useState } from 'react';

import { outcomeColor } from './activity-model.js';
import { styles } from './devtools-styles.js';
import { PayloadPanel } from './exchange-detail.js';

const statusColor = (status: RuntimeActivitySnapshot['executions'][number]['status']) =>
  status === 'running'
    ? '#88afe0'
    : outcomeColor(
        status === 'waiting' ? 'pending' : status === 'failed' ? 'protocol-error' : 'completed',
      );

export const RuntimeActivity = ({
  transport,
  clearRevision,
  hiddenIds,
  setHiddenIds,
}: {
  transport: RuntimeTransport;
  clearRevision: number;
  hiddenIds: ReadonlySet<string>;
  setHiddenIds: (ids: ReadonlySet<string>) => void;
}) => {
  const [snapshot, setSnapshot] = useState<RuntimeActivitySnapshot>();
  const [unavailable, setUnavailable] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const appliedClear = useRef(clearRevision);
  useEffect(() => {
    if (appliedClear.current === clearRevision) return;
    appliedClear.current = clearRevision;
    setHiddenIds(new Set(snapshot?.executions.map(execution => execution.id)));
    setSelectedId(undefined);
  }, [clearRevision, setHiddenIds, snapshot]);
  useEffect(() => {
    const exchange = createRuntimeProtocolExchange({ transport });
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const result = await exchange(
          { family: 'runtime.activity', body: runtimeActivityInspectRequest },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        const parsed = parseRuntimeActivitySnapshot(result);
        if (!parsed) throw new Error('Invalid runtime activity response');
        setSnapshot(parsed);
        setUnavailable(false);
        timer = setTimeout(refresh, 500);
      } catch {
        if (!controller.signal.aborted) setUnavailable(true);
      }
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [transport]);

  const visible = snapshot?.executions.filter(execution => !hiddenIds.has(execution.id)) ?? [];
  const selected = visible.find(execution => execution.id === selectedId);
  return (
    <div style={styles.workspace}>
      <section style={styles.sidebar} aria-label='Shared runtime executions'>
        {unavailable ? <div style={styles.empty}>Runtime activity unavailable.</div> : null}
        {!unavailable && !snapshot ? (
          <div style={styles.empty}>Loading runtime activity…</div>
        ) : null}
        {!unavailable && snapshot && visible.length === 0 ? (
          <div style={styles.empty}>No shared executions yet.</div>
        ) : null}
        <ol style={styles.list}>
          {visible.map(execution => (
            <li key={execution.id} data-execution-id={execution.id}>
              <button
                type='button'
                aria-pressed={selectedId === execution.id}
                style={{
                  ...styles.row,
                  ...(selectedId === execution.id ? styles.selectedRow : {}),
                }}
                onClick={() => setSelectedId(execution.id)}
              >
                <span
                  aria-hidden='true'
                  style={{ ...styles.dot, background: statusColor(execution.status) }}
                />
                <span style={styles.rowMain}>
                  <span style={styles.rowTitle}>{execution.operationId}</span>
                  <span style={styles.rowMeta}>
                    <span>{execution.status}</span>
                    {execution.durationMs !== undefined ? (
                      <span>{execution.durationMs} ms</span>
                    ) : null}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      </section>
      {selected ? (
        <section style={styles.detail} aria-label='Shared execution detail'>
          <header style={styles.detailHeader}>
            <span
              aria-hidden='true'
              style={{ ...styles.dot, background: statusColor(selected.status) }}
            />
            <span style={styles.detailHeadingGroup}>
              <h3 style={styles.detailTitle}>{selected.operationId}</h3>
              <span style={styles.detailMeta} aria-live='polite'>
                <span>{selected.status}</span>
                {selected.durationMs !== undefined ? <span>{selected.durationMs} ms</span> : null}
                <span title={snapshot?.runtimeId}>Runtime {snapshot?.runtimeId.slice(0, 8)}</span>
                <span title={selected.id}>Execution {selected.id.slice(0, 8)}</span>
              </span>
            </span>
          </header>
          <div style={styles.exchangeDetailBody}>
            <div style={styles.payloadGrid}>
              <PayloadPanel title='Request' body={selected.input} />
              <PayloadPanel title='Response' body={selected.response} />
            </div>
          </div>
        </section>
      ) : (
        <div style={styles.empty}>Select a shared execution to inspect it.</div>
      )}
    </div>
  );
};
