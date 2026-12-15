import type { GraphClientCache } from '@ontahi/core';
import {
  isConfigurableRuntimeTransport,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import { authoringDialectPreference } from '@ontahi/language-codemirror';
import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';

import type { OntahiDiagnostics } from '../diagnostics.js';
import type { EntityHistory } from '../entity-history.js';

import { ActivityList } from './activity-list.js';
import {
  activityEntryEvent,
  activityEntryOutcome,
  activityEntryTitle,
  buildActivityEntries,
  graphReadSummary,
  isRecord,
  matchesFilter,
} from './activity-model.js';
import { AuthoringDialectContext } from './authoring-dialect.js';
import { AuthoringSettings } from './authoring-settings.js';
import { CachePanel } from './cache-panel.js';
import { ConsolePanel, type OntahiDevtoolsConsoleOptions } from './console-panel.js';
import { ContextVariantSettings } from './context-variant-settings.js';
import { styles } from './devtools-styles.js';
import { EntityHistorySettings } from './entity-history-panel.js';
import { ExchangeDetail } from './exchange-detail.js';
import { GraphObservationDetail } from './graph-observation-detail.js';
import { jsonViewCss } from './json-view.js';
import { OperationProgressDetail } from './operation-progress-detail.js';
import { PanelResizer } from './panel-resizer.js';
import { RuntimeActivity } from './runtime-activity.js';
import { RuntimeTopology } from './runtime-topology.js';
import { RuntimeTransportSettings } from './runtime-transport-settings.js';

export type DevtoolsPanelProps = {
  readonly applicationSettings?: ReactNode;
  readonly history?: EntityHistory;
  readonly clientCache?: GraphClientCache;
  readonly consoleOptions?: OntahiDevtoolsConsoleOptions;
  readonly diagnostics: OntahiDiagnostics;
  readonly runtimeTransport?: RuntimeTransport<any>;
  readonly runtimeActivityTransport?: RuntimeTransport;
  readonly runtimeTopologyTransport?: RuntimeTransport;
  readonly height: number;
  readonly resize: (height: number) => void;
  readonly close: () => void;
};

export const DevtoolsPanel = ({
  applicationSettings,
  consoleOptions,
  clientCache,
  history,
  diagnostics,
  runtimeTransport,
  runtimeActivityTransport,
  runtimeTopologyTransport,
  height,
  resize,
  close,
}: DevtoolsPanelProps) => {
  const dialect =
    useSyncExternalStore(
      authoringDialectPreference.subscribe,
      authoringDialectPreference.getSnapshot,
      authoringDialectPreference.getServerSnapshot,
    ) ?? 'ts';
  const snapshot = useSyncExternalStore(
    diagnostics.subscribe,
    diagnostics.inspect,
    diagnostics.inspect,
  );
  const [selectedView, setView] = useState<
    'activity' | 'console' | 'cache' | 'settings' | 'topology'
  >('activity');
  const view = selectedView === 'topology' && !runtimeTopologyTransport ? 'activity' : selectedView;
  const [activitySource, setActivitySource] = useState<'local' | 'shared'>('local');
  const [sharedClearRevision, setSharedClearRevision] = useState(0);
  const [hiddenSharedIds, setHiddenSharedIds] = useState<ReadonlySet<string>>(() => new Set());
  const showShared = activitySource === 'shared' && Boolean(runtimeActivityTransport);
  const [settingsSection, setSettingsSection] = useState(
    applicationSettings ? 'Application' : 'Authoring',
  );
  const [consoleOpened, setConsoleOpened] = useState(false);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string>();
  const configurableRuntimeTransport =
    runtimeTransport && isConfigurableRuntimeTransport(runtimeTransport)
      ? runtimeTransport
      : undefined;
  const activities = useMemo(() => buildActivityEntries(snapshot.events), [snapshot]);
  const normalizedFilter = filter.trim().toLowerCase();
  const filteredActivities = normalizedFilter
    ? activities.filter(activity => {
        const event = activityEntryEvent(activity);
        const exchange = activity.kind === 'exchange' ? activity.exchange : undefined;
        return (
          event &&
          matchesFilter(
            [
              activityEntryTitle(activity, dialect),
              event.family,
              event.transportId,
              activityEntryOutcome(activity),
              exchange?.started?.requestId,
              activity.observation?.started?.run.taskId,
              activity.observation?.started?.run.runId,
              ...(activity.derivedRefreshes?.map(refresh =>
                isRecord(refresh.request) ? graphReadSummary(refresh.request, dialect) : undefined,
              ) ?? []),
            ],
            normalizedFilter,
          )
        );
      })
    : activities;
  const selectedActivity = filteredActivities.find(activity => activity.id === selected);
  const activeActivity = selectedActivity ?? filteredActivities[0];

  const clear = () => {
    if (showShared) {
      setSharedClearRevision(value => value + 1);
      return;
    }
    diagnostics.clear();
    setSelected(undefined);
  };

  const renderContent = () => {
    if (view === 'console' && consoleOptions) return null;
    if (view === 'topology' && runtimeTopologyTransport)
      return <RuntimeTopology transport={runtimeTopologyTransport} />;
    if (view === 'cache')
      return (
        <CachePanel
          clientCache={clientCache}
          history={history}
          entities={consoleOptions?.entities.map(entity =>
            'definition' in entity ? entity.definition : entity,
          )}
        />
      );
    if (view === 'settings') {
      const sections = [
        ...(applicationSettings ? [{ name: 'Application', content: applicationSettings }] : []),
        { name: 'Authoring', content: <AuthoringSettings /> },
        {
          name: 'Variants',
          content: (
            <ContextVariantSettings
              {...(runtimeTransport ? { transport: runtimeTransport } : {})}
            />
          ),
        },
        ...(history
          ? [{ name: 'History', content: <EntityHistorySettings history={history} /> }]
          : []),
        ...(configurableRuntimeTransport
          ? [
              {
                name: 'Transport',
                content: (
                  <RuntimeTransportSettings runtimeTransport={configurableRuntimeTransport} />
                ),
              },
            ]
          : []),
      ];
      const active = sections.find(section => section.name === settingsSection) ?? sections[0]!;
      return (
        <section style={styles.settingsWorkspace} aria-label='Devtools settings'>
          <nav style={styles.settingsNav} aria-label='Settings sections'>
            {sections.map(section => (
              <button
                key={section.name}
                type='button'
                style={{
                  ...styles.settingsNavButton,
                  ...(section === active ? styles.settingsNavActive : {}),
                }}
                aria-current={section === active ? 'true' : undefined}
                onClick={() => setSettingsSection(section.name)}
              >
                {section.name}
              </button>
            ))}
          </nav>
          <section style={styles.settingsPage} aria-label={active.name}>
            {active.content}
          </section>
        </section>
      );
    }
    if (showShared && runtimeActivityTransport)
      return (
        <RuntimeActivity
          transport={runtimeActivityTransport}
          clearRevision={sharedClearRevision}
          hiddenIds={hiddenSharedIds}
          setHiddenIds={setHiddenSharedIds}
        />
      );
    return (
      <div style={styles.workspace}>
        <section style={styles.sidebar} aria-label='Runtime traffic'>
          <div style={styles.filterBar}>
            <input
              type='search'
              style={styles.filter}
              value={filter}
              onChange={event => setFilter(event.currentTarget.value)}
              aria-label='Filter diagnostics'
              placeholder='Filter intent, family, transport, outcome…'
            />
          </div>
          <ActivityList
            activities={filteredActivities}
            selectedId={activeActivity?.id}
            select={setSelected}
          />
        </section>
        {activeActivity?.kind === 'graph-observation' ? (
          <GraphObservationDetail
            key={activeActivity.id}
            activity={activeActivity.graphObservation}
          />
        ) : activeActivity?.observation ? (
          <OperationProgressDetail
            key={activeActivity.id}
            activity={activeActivity.observation}
            exchange={activeActivity.kind === 'exchange' ? activeActivity.exchange : undefined}
            derivedRefreshes={activeActivity.derivedRefreshes}
            mutationCommitId={activeActivity.mutationCommitId}
            internalExchanges={activeActivity.internalExchanges}
            internalGraphObservations={activeActivity.internalGraphObservations}
            eventDeliveries={activeActivity.eventDeliveries}
            runtimeTransport={runtimeTransport}
          />
        ) : activeActivity?.kind === 'exchange' ? (
          <ExchangeDetail
            activity={activeActivity.exchange}
            derivedRefreshes={activeActivity.derivedRefreshes}
            mutationCommitId={activeActivity.mutationCommitId}
            internalExchanges={activeActivity.internalExchanges}
            internalGraphObservations={activeActivity.internalGraphObservations}
          />
        ) : (
          <div style={styles.empty}>Select runtime traffic to inspect its semantic detail.</div>
        )}
      </div>
    );
  };

  return (
    <AuthoringDialectContext.Provider value={dialect}>
      <aside style={{ ...styles.panel, height }} aria-label='Ontahí Devtools'>
        <style>{jsonViewCss}</style>
        <PanelResizer height={height} resize={resize} />
        <header style={styles.header}>
          <span style={styles.brand}>
            <span style={styles.eyebrow}>Runtime inspector</span>
            <h2 style={styles.title}>Ontahí Devtools</h2>
          </span>
          <nav style={styles.views} aria-label='Devtools views'>
            {consoleOptions ? (
              <button
                type='button'
                style={{ ...styles.view, ...(view === 'console' ? styles.activeView : {}) }}
                onClick={() => {
                  setConsoleOpened(true);
                  setView('console');
                }}
                aria-pressed={view === 'console'}
              >
                Console
              </button>
            ) : null}
            <button
              type='button'
              style={{ ...styles.view, ...(view === 'activity' ? styles.activeView : {}) }}
              onClick={() => setView('activity')}
              aria-pressed={view === 'activity'}
            >
              Activity{' '}
              {!showShared ? <span style={styles.count}>{filteredActivities.length}</span> : null}
            </button>
            <button
              type='button'
              style={{ ...styles.view, ...(view === 'cache' ? styles.activeView : {}) }}
              onClick={() => setView('cache')}
              aria-pressed={view === 'cache'}
            >
              Cache
            </button>
            {runtimeTopologyTransport ? (
              <button
                type='button'
                style={{ ...styles.view, ...(view === 'topology' ? styles.activeView : {}) }}
                onClick={() => setView('topology')}
                aria-pressed={view === 'topology'}
              >
                Topology
              </button>
            ) : null}
            <button
              type='button'
              style={{ ...styles.view, ...(view === 'settings' ? styles.activeView : {}) }}
              onClick={() => setView('settings')}
              aria-pressed={view === 'settings'}
            >
              Settings
            </button>
          </nav>
          <span style={styles.headerActions}>
            {view === 'activity' && runtimeActivityTransport ? (
              <span role='group' aria-label='Activity source'>
                {(['local', 'shared'] as const).map(source => (
                  <button
                    key={source}
                    type='button'
                    aria-pressed={activitySource === source}
                    style={{
                      ...styles.view,
                      ...(activitySource === source ? styles.activeView : {}),
                    }}
                    onClick={() => setActivitySource(source)}
                  >
                    {source === 'local' ? 'Local' : 'Shared'}
                  </button>
                ))}
              </span>
            ) : null}
            {view === 'activity' ? (
              <button type='button' style={styles.subtleButton} onClick={clear}>
                Clear
              </button>
            ) : null}
            <button
              type='button'
              style={styles.subtleButton}
              onClick={close}
              aria-label='Close Devtools'
            >
              ×
            </button>
          </span>
        </header>
        {consoleOptions && consoleOpened ? (
          <div
            hidden={view !== 'console'}
            style={view === 'console' ? { display: 'contents' } : undefined}
          >
            <ConsolePanel
              options={consoleOptions}
              runtimeTransport={runtimeTransport}
              clientCache={clientCache}
            />
          </div>
        ) : null}
        {renderContent()}
      </aside>
    </AuthoringDialectContext.Provider>
  );
};
