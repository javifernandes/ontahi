import type { GraphReadOrder } from '@ontahi/core';
import { useContext } from 'react';

import {
  formatSelectionExpression,
  formatReadOrder,
  graphCommandSummary,
  graphReadSummary,
  isRecord,
  viewFields,
  type RecordValue,
} from './activity-model.js';
import { AuthoringDialectContext } from './authoring-dialect.js';
import { styles } from './devtools-styles.js';

const isEntityRefValue = (
  value: unknown,
): value is RecordValue & { readonly locator: RecordValue } =>
  isRecord(value) && value.kind === 'entity-ref' && isRecord(value.locator);

const formatLocatorValue = (value: unknown) => {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value === null) return 'null';
  return JSON.stringify(value) ?? String(value);
};

const formatEntityRef = (value: RecordValue & { readonly locator: RecordValue }) => {
  const locator = Object.entries(value.locator);
  if (locator.length === 1 && locator[0]?.[0] === 'id') {
    return formatLocatorValue(locator[0][1]);
  }
  return locator.map(([key, item]) => `${key}: ${formatLocatorValue(item)}`).join(' · ');
};

const formatLeaf = (value: unknown): string => {
  if (isEntityRefValue(value)) return formatEntityRef(value);
  if (value === null) return 'null';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `${value.length} items`;
  if (isRecord(value)) return `${Object.keys(value).length} fields`;
  return String(value ?? '—');
};

const ResourceMetric = ({ label, value }: { readonly label: string; readonly value: string }) => (
  <span role='group' aria-label={`${label} · ${value}`} style={styles.resourceUsageMetric}>
    <span style={styles.resourceUsageMetricLabel}>{label}</span>
    <span style={styles.resourceUsageMetricValue}>{value}</span>
  </span>
);

const ResourceUsageAttempt = ({
  usage,
  index,
}: {
  readonly usage: unknown;
  readonly index: number;
}) => {
  if (!isRecord(usage)) return null;
  return (
    <div key={index} style={styles.semanticCard}>
      <div style={styles.resourceUsageHeader}>
        <span style={{ ...styles.semanticLabel, marginBottom: 0 }}>Resource usage</span>
        <span style={styles.semanticValue}>
          {String(usage.provider ?? 'model')} · {String(usage.model ?? 'unknown')}
        </span>
      </div>
      <div style={styles.resourceUsageMetrics}>
        {[
          ['Input', usage.inputTokens, 'tokens'],
          ['Output', usage.outputTokens, 'tokens'],
          ['Total', usage.totalTokens, 'tokens'],
          ['Cached input', usage.cachedInputTokens, 'tokens'],
          ['Cache write', usage.cacheWriteInputTokens, 'tokens'],
          ['Reasoning', usage.reasoningTokens, 'tokens'],
          ['Duration', usage.durationMs, 'ms'],
        ].map(([label, value, unit]) =>
          value === undefined ? null : (
            <ResourceMetric
              key={String(label)}
              label={String(label)}
              value={`${typeof value === 'number' ? value.toLocaleString() : String(value)} ${String(unit)}`}
            />
          ),
        )}
      </div>
      {!isRecord(usage.activity) ? null : (
        <div style={{ ...styles.resourceUsageSection, marginTop: 9 }}>
          <span style={styles.resourceUsageSectionLabel}>Trace</span>
          <div style={styles.resourceUsageMetrics}>
            <ResourceMetric label='Attempt' value={String(usage.activity.attemptId ?? 'unknown')} />
            <ResourceMetric
              label='Correlation'
              value={String(usage.activity.correlationId ?? 'unknown')}
            />
            {!isRecord(usage.activity.operationAttempt) ? null : (
              <ResourceMetric
                label='Operation attempt'
                value={`${String(usage.activity.operationAttempt.ordinal ?? 'unknown')} · ${String(usage.activity.operationAttempt.attemptId ?? 'unknown')}`}
              />
            )}
            {!isRecord(usage.activity.owner) ? null : (
              <ResourceMetric
                label='Owner'
                value={`${String(usage.activity.owner.kind ?? 'activity')}: ${String(usage.activity.owner.id ?? 'unknown')}`}
              />
            )}
            {!isRecord(usage.activity.origin) ? null : (
              <ResourceMetric
                label='Origin'
                value={`${String(usage.activity.origin.channel ?? 'unknown')}${
                  usage.activity.origin.surface === undefined
                    ? ''
                    : ` · ${String(usage.activity.origin.surface)}`
                }${
                  usage.activity.origin.clientInstanceId === undefined
                    ? ''
                    : ` · client ${String(usage.activity.origin.clientInstanceId)}`
                }`}
              />
            )}
          </div>
          {!isRecord(usage.activity.admission) ? null : (
            <div style={styles.resourceAdmission}>
              <ResourceMetric
                label='Admission'
                value={`Attempt ${String(usage.activity.admission.attempt ?? 'unknown')}${
                  usage.activity.admission.maxAttempts === undefined
                    ? ''
                    : ` of ${String(usage.activity.admission.maxAttempts)}`
                }`}
              />
              {usage.activity.admission.maxOutputTokens === undefined ? null : (
                <ResourceMetric
                  label='Generation ceiling'
                  value={`${String(usage.activity.admission.maxOutputTokens)} output tokens`}
                />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const ResourceAttemptOutcome = ({
  outcome,
  index,
}: {
  readonly outcome: unknown;
  readonly index: number;
}) => {
  if (!isRecord(outcome)) return null;
  const activity = isRecord(outcome.activity) ? outcome.activity : undefined;
  const admission = activity && isRecord(activity.admission) ? activity.admission : undefined;
  const operationAttempt =
    activity && isRecord(activity.operationAttempt) ? activity.operationAttempt : undefined;
  return (
    <div key={index} style={styles.semanticCard}>
      <div style={styles.resourceUsageHeader}>
        <span style={{ ...styles.semanticLabel, marginBottom: 0 }}>Resource attempt</span>
        <span style={styles.semanticValue}>{String(outcome.outcome ?? 'unknown')}</span>
      </div>
      <div style={styles.resourceUsageMetrics}>
        <ResourceMetric
          label='Attempt'
          value={String(admission?.attempt ?? activity?.attemptId ?? 'unknown')}
        />
        <ResourceMetric
          label='Usage reported'
          value={outcome.usageReported === true ? 'yes' : 'no'}
        />
        {operationAttempt ? (
          <ResourceMetric
            label='Operation attempt'
            value={`${String(operationAttempt.ordinal ?? 'unknown')} · ${String(operationAttempt.attemptId ?? 'unknown')}`}
          />
        ) : null}
      </div>
    </div>
  );
};

const ServiceResourceEvidence = ({ value }: { readonly value: unknown }) => {
  if (!isRecord(value)) return null;
  const activity = isRecord(value.activity) ? value.activity : undefined;
  const admission = activity && isRecord(activity.admission) ? activity.admission : undefined;
  return (
    <div style={styles.semanticCard}>
      <div style={styles.resourceUsageHeader}>
        <span style={{ ...styles.semanticLabel, marginBottom: 0 }}>Service Resource</span>
        <span style={styles.semanticValue}>{String(value.resourceId ?? 'unknown')}</span>
      </div>
      <div style={styles.resourceUsageMetrics}>
        {value.provider === undefined ? null : (
          <ResourceMetric label='Provider' value={String(value.provider)} />
        )}
        {value.action === undefined ? null : (
          <ResourceMetric label='Action' value={String(value.action)} />
        )}
        {value.outcome === undefined ? null : (
          <ResourceMetric label='Outcome' value={String(value.outcome)} />
        )}
        {value.attempts === undefined ? null : (
          <ResourceMetric label='Attempts' value={String(value.attempts)} />
        )}
        {value.failedAttempts === undefined ? null : (
          <ResourceMetric label='Failed attempts' value={String(value.failedAttempts)} />
        )}
        {value.durationMs === undefined ? null : (
          <ResourceMetric label='Duration' value={`${String(value.durationMs)} ms`} />
        )}
        {admission?.attempt === undefined ? null : (
          <ResourceMetric
            label='Admission'
            value={`Attempt ${String(admission.attempt)}${
              admission.maxAttempts === undefined ? '' : ` of ${String(admission.maxAttempts)}`
            }`}
          />
        )}
        {activity?.attemptId === undefined ? null : (
          <ResourceMetric label='Attempt' value={String(activity.attemptId)} />
        )}
        {activity?.correlationId === undefined ? null : (
          <ResourceMetric label='Correlation' value={String(activity.correlationId)} />
        )}
      </div>
    </div>
  );
};

export const ResourceEvidenceVisual = ({ evidence }: { readonly evidence: unknown }) => {
  if (!isRecord(evidence)) return null;
  if (evidence.visibility === 'summary') {
    const resources = isRecord(evidence.model)
      ? [{ kind: 'model', ...evidence.model }]
      : Array.isArray(evidence.resources)
        ? evidence.resources
        : [];
    return (
      <>
        {resources.map((resource, index) =>
          isRecord(resource) && resource.kind === 'model' ? (
            <div key={`model-summary-${index}`} style={styles.semanticCard}>
              <span style={styles.semanticLabel}>Resource usage summary</span>
              <div style={styles.resourceUsageMetrics}>
                <ResourceMetric label='Attempts' value={String(resource.attempts ?? 'unknown')} />
                {resource.reportedAttempts === undefined ? null : (
                  <ResourceMetric
                    label='Reported attempts'
                    value={String(resource.reportedAttempts)}
                  />
                )}
                {resource.failedAttempts === undefined ? null : (
                  <ResourceMetric label='Failed attempts' value={String(resource.failedAttempts)} />
                )}
                {resource.inputTokens === undefined ? null : (
                  <ResourceMetric label='Input' value={`${String(resource.inputTokens)} tokens`} />
                )}
                {resource.outputTokens === undefined ? null : (
                  <ResourceMetric
                    label='Output'
                    value={`${String(resource.outputTokens)} tokens`}
                  />
                )}
                {resource.totalTokens === undefined ? null : (
                  <ResourceMetric label='Total' value={`${String(resource.totalTokens)} tokens`} />
                )}
                {resource.durationMs === undefined ? null : (
                  <ResourceMetric label='Duration' value={`${String(resource.durationMs)} ms`} />
                )}
              </div>
            </div>
          ) : (
            <ServiceResourceEvidence key={`service-summary-${index}`} value={resource} />
          ),
        )}
      </>
    );
  }
  if (evidence.visibility !== 'debug') return null;
  if (isRecord(evidence.model)) {
    const usage = Array.isArray(evidence.model.attempts) ? evidence.model.attempts : [];
    const outcomes = Array.isArray(evidence.model.attemptOutcomes)
      ? evidence.model.attemptOutcomes
      : [];
    return (
      <>
        {outcomes.map((outcome, index) => (
          <ResourceAttemptOutcome key={`model-outcome-${index}`} outcome={outcome} index={index} />
        ))}
        {usage.map((attempt, index) => (
          <ResourceUsageAttempt key={`model-usage-${index}`} usage={attempt} index={index} />
        ))}
      </>
    );
  }
  const attempts = Array.isArray(evidence.attempts) ? evidence.attempts : [];
  return (
    <>
      {attempts.map((attempt, index) => {
        if (!isRecord(attempt) || attempt.kind !== 'model')
          return <ServiceResourceEvidence key={`service-attempt-${index}`} value={attempt} />;
        return (
          <div key={`model-attempt-${index}`}>
            <ResourceAttemptOutcome outcome={attempt} index={index} />
            {!isRecord(attempt.usage) ? null : (
              <ResourceUsageAttempt
                usage={{ ...attempt.usage, activity: attempt.activity }}
                index={index}
              />
            )}
          </div>
        );
      })}
    </>
  );
};

export type ResultTableOrdering = {
  readonly fields: readonly string[];
  readonly order?: GraphReadOrder;
  readonly disabledReason: (fieldName: string) => string | undefined;
  readonly onSort: (fieldName: string) => void;
};

const columnSort = (order: GraphReadOrder | undefined, column: string) => {
  if (order?.fieldName !== column) return undefined;
  return order.direction === 'asc' ? 'ascending' : 'descending';
};

const columnSortIcon = (order: GraphReadOrder | undefined, column: string, disabled: boolean) => {
  if (order?.fieldName === column) return order.direction === 'asc' ? '↑' : '↓';
  return disabled ? '—' : '↕';
};

export const ResultTable = ({
  value,
  ordering,
}: {
  readonly value: readonly unknown[];
  readonly ordering?: ResultTableOrdering;
}) => {
  const records = value.filter(isRecord);
  if (records.length !== value.length || (records.length === 0 && !ordering?.fields.length)) {
    return (
      <div style={styles.semanticCard}>
        <span style={styles.semanticLabel}>Result</span>
        <span style={styles.semanticValue}>{value.map(formatLeaf).join(', ') || 'Empty list'}</span>
      </div>
    );
  }
  const availableColumns = records.length
    ? [...new Set(records.flatMap(record => Object.keys(record)))]
    : (ordering?.fields ?? []);
  const columns = ordering ? availableColumns : availableColumns.slice(0, 8);
  return (
    <div style={styles.tableWrap}>
      <table style={styles.table}>
        {ordering && (records.length === 0 || records.length > 50) ? (
          <caption style={styles.consoleHint}>
            {records.length === 0
              ? 'Empty list'
              : `Showing the first 50 of ${records.length} returned rows.`}
          </caption>
        ) : null}
        <thead>
          <tr>
            {columns.map(column => {
              const disabledReason = ordering?.disabledReason(column);
              return (
                <th
                  key={column}
                  style={{ ...styles.tableCell, color: '#7fa28f', textAlign: 'left' }}
                  aria-sort={columnSort(ordering?.order, column)}
                >
                  {ordering?.fields.includes(column) ? (
                    <button
                      type='button'
                      aria-disabled={Boolean(disabledReason)}
                      aria-label={`Sort by ${column}`}
                      title={
                        disabledReason ??
                        'Change Query ordering and run (ascending → descending → none)'
                      }
                      style={{
                        ...styles.tableSortButton,
                        ...(disabledReason ? styles.disabledButton : {}),
                      }}
                      onClick={() => {
                        if (!disabledReason) ordering.onSort(column);
                      }}
                    >
                      {column}{' '}
                      <span aria-hidden='true'>
                        {columnSortIcon(ordering.order, column, Boolean(disabledReason))}
                      </span>
                    </button>
                  ) : (
                    column
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {records.slice(0, 50).map((record, index) => (
            <tr key={index}>
              {columns.map(column => (
                <td key={column} style={styles.tableCell} title={formatLeaf(record[column])}>
                  {formatLeaf(record[column])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const DomainValue = ({
  value,
  nested = false,
}: {
  readonly value: unknown;
  readonly nested?: boolean;
}) => {
  if (Array.isArray(value)) {
    if (nested && (!value.length || value.some(item => !isRecord(item))))
      return (
        <span style={styles.semanticValue}>{value.map(formatLeaf).join(', ') || 'Empty list'}</span>
      );
    return <ResultTable value={value} />;
  }
  if (!isRecord(value)) return <span style={styles.semanticValue}>{formatLeaf(value)}</span>;
  if (isEntityRefValue(value)) {
    return <span style={styles.semanticValue}>{formatEntityRef(value)}</span>;
  }
  if (value.kind === 'graph-read-result') return <DomainValue value={value.value} />;
  const fields = Object.entries(value);
  return (
    <div style={{ ...styles.semanticGrid, paddingInlineStart: nested ? 12 : 0 }}>
      {fields.map(([key, item], index) => (
        <div
          key={key}
          style={
            index < fields.length - 1
              ? styles.semanticCard
              : { ...styles.semanticCard, borderBottom: 0, paddingBottom: 0 }
          }
        >
          <span style={styles.semanticLabel}>{key}</span>
          {Array.isArray(item) || isRecord(item) ? (
            <DomainValue value={item} nested />
          ) : (
            <span style={styles.semanticValue}>{formatLeaf(item)}</span>
          )}
        </div>
      ))}
    </div>
  );
};

const DomainProjection = ({
  label,
  value,
  empty,
}: {
  readonly label: string;
  readonly value: unknown;
  readonly empty: string;
}) => (
  <div style={styles.semanticSection}>
    <span style={{ ...styles.semanticLabel, marginBottom: 0 }}>{label}</span>
    {value === undefined ? (
      <span style={styles.semanticValue}>{empty}</span>
    ) : (
      <DomainValue value={value} />
    )}
  </div>
);

const operationFailureValue = (result: RecordValue) =>
  Object.fromEntries(
    Object.entries(result).filter(([key]) => key !== 'ok' && key !== 'kind' && key !== 'executed'),
  );

const OperationPayloadVisual = ({ body }: { readonly body: RecordValue }) => {
  if (body.kind === 'invoke' || body.kind === 'check-permission') {
    return <DomainProjection label='Input' value={body.input} empty='No input.' />;
  }
  if (body.kind === 'invocation-result' && isRecord(body.result)) {
    return (
      <>
        {body.result.ok === true ? (
          <DomainProjection
            label='Returned value'
            value={body.result.value}
            empty='No value returned.'
          />
        ) : (
          <DomainProjection
            label='Failure'
            value={operationFailureValue(body.result)}
            empty='Failed.'
          />
        )}
        <ResourceEvidenceVisual evidence={body.resourceEvidence} />
      </>
    );
  }
  if (body.kind === 'permission-result') {
    return <DomainProjection label='Permission' value={body.result} empty='No result.' />;
  }
  if (body.kind === 'protocol-error') {
    return <DomainProjection label='Protocol error' value={body.error} empty='Unknown error.' />;
  }
  return <DomainValue value={body} />;
};

const ModelCommandPayloadVisual = ({ body }: { readonly body: RecordValue }) => {
  if (body.kind === 'model-command') {
    return (
      <>
        <p style={styles.semanticHeadline}>{String(body.text ?? '')}</p>
        <DomainProjection label='Language' value={body.language} empty='Runtime default.' />
      </>
    );
  }
  if (body.kind === 'model-command-result' && isRecord(body.result)) {
    const output = body.result.operationOutput;
    const variant =
      isRecord(output) &&
      isRecord(output.contextVariant) &&
      typeof output.contextVariant.id === 'string' &&
      (output.contextVariant.source === 'default' || output.contextVariant.source === 'override')
        ? { id: output.contextVariant.id, source: output.contextVariant.source }
        : undefined;
    return (
      <>
        <p style={styles.semanticHeadline}>{String(body.result.message ?? '')}</p>
        <div style={styles.semanticGrid}>
          <div style={styles.semanticCard}>
            <span style={styles.semanticLabel}>Outcome</span>
            <span style={styles.semanticValue}>{String(body.result.status ?? 'unknown')}</span>
          </div>
          {variant && (
            <div style={styles.semanticCard}>
              <span style={styles.semanticLabel}>Context variant</span>
              <span style={styles.semanticValue}>
                {variant.id} · {variant.source}
              </span>
            </div>
          )}
          {body.result.request === undefined ? null : (
            <div style={styles.semanticCard}>
              <span style={styles.semanticLabel}>
                {isRecord(body.result.request) && body.result.request.kind === 'graph-read'
                  ? 'Canonical read'
                  : 'Canonical action'}
              </span>
              <DomainValue value={body.result.request} />
            </div>
          )}
          {body.result.response === undefined ? null : (
            <div style={styles.semanticCard}>
              <span style={styles.semanticLabel}>Read result</span>
              <DomainValue
                value={
                  isRecord(body.result.response) &&
                  body.result.response.kind === 'graph-read-result'
                    ? body.result.response.value
                    : body.result.response
                }
              />
            </div>
          )}
          <ResourceEvidenceVisual evidence={body.resourceEvidence} />
        </div>
      </>
    );
  }
  return <DomainValue value={body} />;
};

const GraphReadVisual = ({ body }: { readonly body: RecordValue }) => {
  const dialect = useContext(AuthoringDialectContext);
  const selection = isRecord(body.selection) ? body.selection : undefined;
  const view = isRecord(body.view) ? body.view : undefined;
  const fields = viewFields(view);
  return (
    <>
      <p style={styles.semanticHeadline}>{graphReadSummary(body, dialect)}</p>
      <div style={styles.semanticGrid}>
        <div style={styles.semanticCard}>
          <span style={styles.semanticLabel}>Selection</span>
          <span style={styles.semanticValue}>
            {String(selection?.entityName ?? 'Unknown')}
            {' · '}
            {formatSelectionExpression(selection?.expression, dialect)}
          </span>
        </div>
        {Array.isArray(body.orderBy) ? (
          <div style={styles.semanticCard}>
            <span style={styles.semanticLabel}>Order</span>
            <span style={styles.semanticValue}>
              {body.orderBy
                .map(order => formatReadOrder(order, dialect))
                .filter(Boolean)
                .join(', ')}
            </span>
          </div>
        ) : null}
        {view ? (
          <div style={styles.semanticCard}>
            <span style={styles.semanticLabel}>
              View {typeof view.name === 'string' ? `· ${view.name}` : ''}
            </span>
            <span style={styles.chips}>
              {fields.map(field => (
                <span key={field} style={styles.chip}>
                  {field}
                </span>
              ))}
            </span>
          </div>
        ) : null}
      </div>
    </>
  );
};

const GraphCommandVisual = ({ body }: { readonly body: RecordValue }) => {
  const command = isRecord(body.command) ? body.command : undefined;
  const relation = command && isRecord(command.relation) ? command.relation : undefined;
  if (!command || command.kind !== 'ordered-relationship-command' || !relation) {
    return <DomainValue value={body} />;
  }
  const position = isRecord(command.position) ? command.position : undefined;
  const destination = position?.before
    ? `Before ${formatLeaf(position.before)}`
    : position?.after
      ? `After ${formatLeaf(position.after)}`
      : position?.at === 'start'
        ? 'Start of list'
        : position?.at === 'end'
          ? 'End of list'
          : 'Unknown destination';
  return (
    <>
      <p style={styles.semanticHeadline}>{graphCommandSummary(body)}</p>
      <div style={styles.semanticGrid}>
        <div style={styles.semanticCard}>
          <span style={styles.semanticLabel}>Source / List</span>
          <span style={styles.semanticValue}>
            {String(relation.sourceEntityName ?? 'Entity')}.
            {String(relation.relationName ?? 'relation')}
            {' · '}
            {formatLeaf(command.source)}
          </span>
        </div>
        <div style={styles.semanticCard}>
          <span style={styles.semanticLabel}>Moving item</span>
          <span style={styles.semanticValue}>{formatLeaf(command.member)}</span>
        </div>
        <div style={styles.semanticCard}>
          <span style={styles.semanticLabel}>Destination</span>
          <span style={styles.semanticValue}>{destination}</span>
        </div>
      </div>
    </>
  );
};

export const SemanticPayload = ({ value }: { readonly value: unknown }) => {
  if (!isRecord(value)) return <DomainValue value={value} />;
  if (value.kind === 'graph-read') return <GraphReadVisual body={value} />;
  if (value.kind === 'graph-command') return <GraphCommandVisual body={value} />;
  if (value.kind === 'model-command' || value.kind === 'model-command-result')
    return <ModelCommandPayloadVisual body={value} />;
  if (
    value.kind === 'invoke' ||
    value.kind === 'check-permission' ||
    value.kind === 'invocation-result' ||
    value.kind === 'permission-result' ||
    value.kind === 'protocol-error'
  ) {
    return <OperationPayloadVisual body={value} />;
  }
  return <DomainValue value={value} />;
};
