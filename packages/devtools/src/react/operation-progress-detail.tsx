import type { TaskInteractionResponse, TaskSnapshot } from '@ontahi/core/runtime/contracts';
import {
  createRuntimeProtocolExchange,
  isDurableOperationProtocolError,
  parseDurableOperationProtocolResponse,
  toDurableOperationInteractionResponseRequest,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import { useContext, useMemo, useState } from 'react';

import type { RuntimeDiagnosticOutcome } from '../diagnostics.js';

import { ActivityMessage } from './activity-message.js';
import {
  formatClock,
  exchangeInteractionState,
  operationProgressState,
  outcomeColor,
  semanticSummary,
  type DerivedGraphRefresh,
  type ExchangeActivity,
  type ObservationSnapshot,
  type OperationProgressActivity,
} from './activity-model.js';
import { AuthoringDialectContext } from './authoring-dialect.js';
import { CausalEffects } from './causal-effects.js';
import { styles } from './devtools-styles.js';
import { EventDeliveryDetail } from './event-delivery-detail.js';
import { ExecutionPlacement } from './execution-placement.js';
import type { GraphObservationActivity } from './graph-observation-model.js';
import { OperationInteraction } from './operation-interaction.js';
import { RuntimeTrace } from './runtime-trace.js';
import { ResourceEvidenceVisual } from './semantic-payload.js';

const snapshotOutcome = (
  status: ObservationSnapshot['snapshot']['status'],
): RuntimeDiagnosticOutcome | 'pending' => {
  if (status === 'completed' || status === 'failed' || status === 'cancelled') return status;
  return 'pending';
};

export const OperationProgressDetail = ({
  activity,
  exchange,
  derivedRefreshes = [],
  mutationCommitId: correlatedMutationCommitId,
  internalExchanges = [],
  internalGraphObservations = [],
  eventDeliveries = [],
  runtimeTransport,
}: {
  readonly activity: OperationProgressActivity;
  readonly exchange?: ExchangeActivity;
  readonly derivedRefreshes?: readonly DerivedGraphRefresh[];
  readonly mutationCommitId?: string;
  readonly internalExchanges?: readonly ExchangeActivity[];
  readonly internalGraphObservations?: readonly GraphObservationActivity[];
  readonly eventDeliveries?: readonly unknown[];
  readonly runtimeTransport?: RuntimeTransport<any>;
}) => {
  const [showText, setShowText] = useState(true);
  const dialect = useContext(AuthoringDialectContext);
  const hasCorrelatedEffects = Boolean(
    correlatedMutationCommitId || derivedRefreshes.length > 0 || eventDeliveries.length > 0,
  );
  const runtimeStepCount = internalExchanges.length + internalGraphObservations.length;
  const [activeSection, setActiveSection] = useState<'progress' | 'effects' | 'runtime'>(() =>
    hasCorrelatedEffects ? 'effects' : 'progress',
  );
  const [responding, setResponding] = useState(false);
  const [responseError, setResponseError] = useState<string>();
  const [answeredInteraction, setAnsweredInteraction] = useState<string>();
  const runtimeExchange = useMemo(
    () =>
      runtimeTransport ? createRuntimeProtocolExchange({ transport: runtimeTransport }) : null,
    [runtimeTransport],
  );
  const event =
    activity.settled ?? activity.snapshots[activity.snapshots.length - 1] ?? activity.started;
  if (!event) return null;
  const outcome = activity.settled?.outcome ?? 'pending';
  const title = exchange ? semanticSummary(exchange, dialect) : `${event.run.taskId}()`;
  const state = operationProgressState(activity);
  const initialInteraction = exchange ? exchangeInteractionState(exchange) : undefined;
  const latestSnapshot = activity.snapshots[activity.snapshots.length - 1]?.snapshot;
  const resourceEvidence = latestSnapshot?.progress?.resourceEvidence;
  const mutationCommitId =
    correlatedMutationCommitId ??
    activity.snapshots
      .slice()
      .reverse()
      .find(snapshot => snapshot.snapshot.mutationCommitId)?.snapshot.mutationCommitId;
  const settlementDuplicatesLatestSnapshot =
    activity.settled !== undefined && latestSnapshot?.status === activity.settled.outcome;
  let taskSnapshot: TaskSnapshot | undefined;
  if (latestSnapshot) {
    const parsed = parseDurableOperationProtocolResponse({
      version: 1,
      kind: 'snapshot',
      snapshot: latestSnapshot,
    });
    if (parsed.success && !isDurableOperationProtocolError(parsed.response)) {
      taskSnapshot = parsed.response.snapshot;
    }
  }
  const interaction =
    taskSnapshot?.interaction?.id === answeredInteraction ? undefined : taskSnapshot?.interaction;
  const respond = async (response: TaskInteractionResponse) => {
    if (!runtimeExchange) return;
    setResponding(true);
    setResponseError(undefined);
    try {
      const result = await runtimeExchange({
        family: 'durable.operation',
        body: toDurableOperationInteractionResponseRequest(event.run, response),
      });
      const parsed = parseDurableOperationProtocolResponse(result);
      if (!parsed.success) throw new Error(parsed.error.error.message);
      if (isDurableOperationProtocolError(parsed.response))
        throw new Error(parsed.response.error.message);
      setAnsweredInteraction(response.interactionId);
    } catch (cause) {
      setResponseError(
        cause instanceof Error ? cause.message : 'Could not answer the Interaction.',
      );
    } finally {
      setResponding(false);
    }
  };
  return (
    <section style={styles.detail} aria-label='Selected diagnostic detail'>
      <header style={styles.detailHeader}>
        <span style={{ ...styles.dot, background: outcomeColor(outcome) }} />
        <span style={styles.detailHeadingGroup}>
          <h3 style={styles.detailTitle}>{title}</h3>
          <span style={styles.detailMeta}>
            <span style={styles.family}>{state.label}</span>
            <span style={styles.operationRunId} title={`Run ${event.run.runId}`}>
              Run {event.run.runId}
            </span>
            <span>{event.transportId}</span>
            <span>{activity.snapshots.length} updates</span>
            <span>{activity.settled?.durationMs ?? '…'} ms</span>
            <span>{outcome}</span>
          </span>
        </span>
      </header>
      <div style={styles.runBody}>
        <ExecutionPlacement placement={exchange?.settled?.response?.metadata?.placement} />
        {resourceEvidence ? (
          <div style={styles.operationResourceEvidence}>
            <ResourceEvidenceVisual evidence={resourceEvidence} />
          </div>
        ) : null}
        <nav style={styles.operationTabs} role='tablist' aria-label='Operation detail sections'>
          <button
            type='button'
            role='tab'
            aria-selected={activeSection === 'progress'}
            style={{
              ...styles.operationTab,
              ...(activeSection === 'progress' ? styles.activeOperationTab : {}),
            }}
            onClick={() => setActiveSection('progress')}
          >
            Progress <span style={styles.operationTabCount}>{activity.snapshots.length}</span>
          </button>
          {mutationCommitId || derivedRefreshes.length > 0 || eventDeliveries.length > 0 ? (
            <button
              type='button'
              role='tab'
              aria-selected={activeSection === 'effects'}
              style={{
                ...styles.operationTab,
                ...(activeSection === 'effects' ? styles.activeOperationTab : {}),
              }}
              onClick={() => setActiveSection('effects')}
            >
              Effects{' '}
              <span style={styles.operationTabCount}>
                {derivedRefreshes.length + eventDeliveries.length}
              </span>
            </button>
          ) : null}
          {runtimeStepCount > 0 ? (
            <button
              type='button'
              role='tab'
              aria-selected={activeSection === 'runtime'}
              style={{
                ...styles.operationTab,
                ...(activeSection === 'runtime' ? styles.activeOperationTab : {}),
              }}
              onClick={() => setActiveSection('runtime')}
            >
              Runtime <span style={styles.operationTabCount}>{runtimeStepCount}</span>
            </button>
          ) : null}
        </nav>
        {activeSection === 'effects' ? (
          <div role='tabpanel' aria-label='Operation effects'>
            <CausalEffects
              mutationCommitId={mutationCommitId}
              refreshes={derivedRefreshes}
              showHeading={false}
            />
            {eventDeliveries.length > 0 ? (
              <section aria-label='Events' style={styles.eventSection}>
                <span style={styles.semanticLabel}>Events</span>
                {eventDeliveries.map((delivery, index) => (
                  <EventDeliveryDetail key={index} delivery={delivery} />
                ))}
              </section>
            ) : null}
          </div>
        ) : activeSection === 'runtime' ? (
          <div role='tabpanel' aria-label='Operation runtime trace'>
            <RuntimeTrace
              exchanges={internalExchanges}
              graphObservations={internalGraphObservations}
              collapsible={false}
            />
          </div>
        ) : (
          <div role='tabpanel' aria-label='Operation progress'>
            {interaction ? (
              runtimeExchange ? (
                <OperationInteraction
                  interaction={interaction}
                  responding={responding}
                  respond={response => void respond(response)}
                />
              ) : (
                <span role='alert' style={styles.consoleError}>
                  The configured Runtime Transport cannot answer this Interaction.
                </span>
              )
            ) : null}
            {responseError ? (
              <span role='alert' style={styles.consoleError}>
                {responseError}
              </span>
            ) : null}
            {activity.textBySequence?.size || activity.relatedText?.length ? (
              <label>
                <input
                  type='checkbox'
                  checked={showText}
                  onChange={event => setShowText(event.target.checked)}
                />
                <span>Show incremental text</span>
              </label>
            ) : null}
            {showText && activity.relatedText?.length ? (
              <ol style={styles.messageList} aria-label='Text from other observations'>
                {activity.relatedText.map(event => (
                  <ActivityMessage
                    key={event.fragment.id}
                    direction='←'
                    outcome='success'
                    title='Text from another observation'
                    time={formatClock(event.at)}
                    transport={event.transportId}
                    detail={`update #${event.sequence}`}
                    incrementalText={event.fragment.text}
                    value={event}
                    label={`Text from observation ${event.observationId}, update ${event.sequence}`}
                  />
                ))}
              </ol>
            ) : null}
            <ol style={styles.messageList} aria-label='Operation progress messages'>
              {exchange?.started ? (
                <ActivityMessage
                  direction='→'
                  outcome={
                    initialInteraction ? 'pending' : (exchange.settled?.outcome ?? 'pending')
                  }
                  title={initialInteraction?.title ?? 'invoke'}
                  time={formatClock(exchange.started.at)}
                  transport={exchange.started.transportId}
                  detail={
                    initialInteraction?.optionCount === undefined
                      ? undefined
                      : `${initialInteraction.optionCount} options`
                  }
                  value={exchange.started.request}
                  label='Invocation request JSON'
                  response={
                    exchange.started.transportKind === 'fetch' && exchange.settled?.response
                      ? { value: exchange.settled.response, label: 'Invocation response JSON' }
                      : undefined
                  }
                />
              ) : null}
              {activity.started ? (
                <ActivityMessage
                  direction='←'
                  outcome='pending'
                  title='progress stream opened'
                  time={formatClock(activity.started.at)}
                  transport={activity.started.transportId}
                  value={activity.started}
                  label='Progress start JSON'
                />
              ) : null}
              {activity.snapshots.map(snapshot => {
                const progress = snapshot.snapshot.progress;
                const detail = progress?.message ?? progress?.phase;
                const snapshotState = operationProgressState({
                  ...activity,
                  snapshots: [snapshot],
                  settled: undefined,
                });
                return (
                  <ActivityMessage
                    key={`${snapshot.observationId}:${snapshot.sequence}`}
                    direction='←'
                    outcome={snapshotOutcome(snapshot.snapshot.status)}
                    title={
                      snapshot.snapshot.interaction ||
                      snapshot.snapshot.waitingOn ||
                      snapshot.snapshot.resumedBy
                        ? snapshotState.title
                        : `${snapshot.snapshot.status}${detail ? ` · ${detail}` : ''}`
                    }
                    time={formatClock(snapshot.at)}
                    transport={snapshot.transportId}
                    detail={`update #${snapshot.sequence}${
                      typeof progress?.percent === 'number' ? ` · ${progress.percent}%` : ''
                    }`}
                    incrementalText={
                      showText
                        ? activity.textBySequence?.get(snapshot.sequence)?.fragment.text
                        : undefined
                    }
                    value={snapshot.snapshot}
                    label={`Progress update ${snapshot.sequence} JSON`}
                  />
                );
              })}
              {activity.settled && !settlementDuplicatesLatestSnapshot ? (
                <ActivityMessage
                  direction='—'
                  outcome={activity.settled.outcome}
                  title={activity.settled.outcome}
                  time={formatClock(activity.settled.at)}
                  transport={activity.settled.transportId}
                  detail={`${activity.settled.durationMs} ms`}
                  value={activity.settled}
                  label='Progress settlement JSON'
                />
              ) : null}
            </ol>
          </div>
        )}
      </div>
    </section>
  );
};
