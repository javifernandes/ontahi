import type { ConsoleDialect } from '@ontahi/language';

import type {
  ExchangeDiagnosticEvent,
  EventObservationDiagnosticEvent,
  GraphObservationDiagnosticEvent,
  ObservationDiagnosticEvent,
  OntahiDiagnosticEvent,
  RuntimeDiagnosticOutcome,
} from '../diagnostics.js';

import {
  buildGraphObservationActivities,
  graphObservationEvent,
  type GraphObservationActivity,
} from './graph-observation-model.js';

export type ExchangeStarted = Extract<ExchangeDiagnosticEvent, { kind: 'exchange.started' }>;
export type ExchangeSettled = Extract<ExchangeDiagnosticEvent, { kind: 'exchange.settled' }>;
export type ObservationStarted = Extract<
  ObservationDiagnosticEvent,
  { kind: 'observation.started' }
>;
export type ObservationSnapshot = Extract<
  ObservationDiagnosticEvent,
  { kind: 'observation.snapshot' }
>;
type ObservationText = Extract<ObservationDiagnosticEvent, { kind: 'observation.text' }>;
export type ObservationSettled = Extract<
  ObservationDiagnosticEvent,
  { kind: 'observation.settled' }
>;
export type RecordValue = Record<string, unknown>;

export type ExchangeActivity = {
  readonly id: string;
  readonly started?: ExchangeStarted;
  readonly settled?: ExchangeSettled;
  readonly at: number;
};

export type DerivedGraphRefresh = {
  readonly id: string;
  readonly source: 'exchange' | 'observation';
  readonly request?: unknown;
  readonly transportId: string;
  readonly durationMs?: number;
  readonly sequence?: number;
  readonly at: number;
  readonly rowCount?: number;
  readonly overflow: boolean;
};

export type OperationProgressActivity = {
  readonly id: string;
  readonly started?: ObservationStarted;
  readonly snapshots: readonly ObservationSnapshot[];
  readonly textBySequence?: ReadonlyMap<number, ObservationText>;
  readonly relatedText?: readonly ObservationText[];
  readonly settled?: ObservationSettled;
  readonly at: number;
};

export type OperationProgressState = {
  readonly label: string;
  readonly title: string;
};

const interactionProgressState = (interaction: RecordValue): OperationProgressState | undefined => {
  if (
    interaction.kind === 'approval' &&
    isRecord(interaction.proposal) &&
    typeof interaction.proposal.summary === 'string'
  )
    return {
      label: 'approval requested',
      title: `Approval requested · ${interaction.proposal.summary}`,
    };
  if (interaction.kind === 'choice' && typeof interaction.prompt === 'string')
    return { label: 'choice requested', title: `Choice requested · ${interaction.prompt}` };
  return undefined;
};

export const operationProgressState = (
  activity: OperationProgressActivity,
): OperationProgressState => {
  const latest = activity.snapshots[activity.snapshots.length - 1]?.snapshot;
  if (latest && isRecord(latest.interaction)) {
    const state = interactionProgressState(latest.interaction);
    if (state) return state;
  }
  if (latest && isRecord(latest.waitingOn) && latest.waitingOn.kind === 'event') {
    const eventId =
      typeof latest.waitingOn.eventId === 'string' ? latest.waitingOn.eventId : 'Event';
    return { label: 'waiting', title: `Waiting for ${eventId}` };
  }
  if (latest && isRecord(latest.resumedBy) && latest.resumedBy.kind === 'event') {
    const eventId =
      typeof latest.resumedBy.eventId === 'string' ? latest.resumedBy.eventId : 'Event';
    const provider = isRecord(latest.resumedBy.ingress)
      ? latest.resumedBy.ingress.provider
      : undefined;
    return {
      label: 'resumed',
      title: `${eventId} received${typeof provider === 'string' ? ` · ${provider}` : ''}`,
    };
  }
  if (latest && ['completed', 'failed', 'cancelled'].includes(latest.status))
    return { label: 'operation', title: latest.status };
  if (latest?.progress) {
    const detail = latest.progress.message ?? latest.progress.phase;
    if (detail) return { label: 'progress', title: `Progress · ${detail}` };
  }
  if (latest) return { label: latest.status, title: latest.status };
  return { label: 'operation progress', title: 'Progress stream opened' };
};

export const exchangeInteractionState = (
  activity: ExchangeActivity,
): (OperationProgressState & { readonly optionCount?: number }) | undefined => {
  const body = activity.settled?.response?.body;
  if (
    !isRecord(body) ||
    body.kind !== 'model-command-result' ||
    !isRecord(body.result) ||
    body.result.status !== 'pending' ||
    !isRecord(body.result.interaction)
  )
    return undefined;
  const state = interactionProgressState(body.result.interaction);
  if (!state) return undefined;
  return {
    ...state,
    ...(body.result.interaction.kind === 'choice' && Array.isArray(body.result.interaction.options)
      ? { optionCount: body.result.interaction.options.length }
      : {}),
  };
};

export type ActivityEntry =
  | {
      readonly kind: 'graph-observation';
      readonly id: string;
      readonly at: number;
      readonly graphObservation: GraphObservationActivity;
      readonly observation?: never;
      readonly derivedRefreshes?: never;
      readonly mutationCommitId?: string;
      readonly eventDeliveries?: never;
    }
  | {
      readonly kind: 'exchange';
      readonly id: string;
      readonly at: number;
      readonly exchange: ExchangeActivity;
      readonly observation?: OperationProgressActivity;
      readonly derivedRefreshes?: readonly DerivedGraphRefresh[];
      readonly mutationCommitId?: string;
      readonly internalExchanges?: readonly ExchangeActivity[];
      readonly internalGraphObservations?: readonly GraphObservationActivity[];
      readonly eventDeliveries?: readonly unknown[];
    }
  | {
      readonly kind: 'observation';
      readonly id: string;
      readonly at: number;
      readonly observation: OperationProgressActivity;
      readonly derivedRefreshes?: readonly DerivedGraphRefresh[];
      readonly mutationCommitId?: string;
      readonly internalExchanges?: readonly ExchangeActivity[];
      readonly internalGraphObservations?: readonly GraphObservationActivity[];
      readonly eventDeliveries?: readonly unknown[];
    };

export const isRecord = (value: unknown): value is RecordValue =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const outcomeColor = (outcome: RuntimeDiagnosticOutcome | 'pending') => {
  if (outcome === 'success' || outcome === 'completed') return '#62d899';
  if (outcome === 'pending') return '#ddb45f';
  if (outcome === 'aborted' || outcome === 'consumer-closed') return '#93a69c';
  return '#ec7d78';
};

export const formatClock = (value: number) =>
  new Date(value).toLocaleTimeString([], {
    hour12: false,
    minute: '2-digit',
    second: '2-digit',
  });

export const matchesFilter = (values: Array<string | number | undefined>, filter: string) =>
  values.some(value =>
    String(value ?? '')
      .toLowerCase()
      .includes(filter),
  );

const formatInlineValue = (value: unknown): string => {
  if (
    isRecord(value) &&
    value.kind === 'entity-ref' &&
    typeof value.entityName === 'string' &&
    isRecord(value.locator)
  )
    return `${value.entityName} ${JSON.stringify(value.locator)}`;
  const formatted =
    typeof value === 'string' ? `"${value}"` : (JSON.stringify(value) ?? String(value));
  return formatted.length > 42 ? `${formatted.slice(0, 39)}…` : formatted;
};

const declarativeOperators = new Map([
  ['eq', '='],
  ['gt', '>'],
  ['gte', '>='],
  ['lt', '<'],
  ['lte', '<='],
]);

const declarativePredicate = (value: unknown): string => {
  if (!isRecord(value) || typeof value.kind !== 'string') return 'selection';
  if (value.kind === 'all' || value.kind === 'none') return value.kind;
  if (value.kind === 'references' && Array.isArray(value.refs))
    return `references (${value.refs.length})`;
  if (value.kind === 'relation-image' && isRecord(value.source))
    return `member of (${String(value.source.entityName)} ${formatSelectionExpression(value.source.expression, 'declarative')} through ${String(value.relationName)})`;
  if (value.kind === 'predicate' && typeof value.fieldName === 'string') {
    if (value.operator === 'in' && Array.isArray(value.values))
      return `${value.fieldName} in ${formatInlineValue(value.values)}`;
    if (value.operator === 'isNull') return `${value.fieldName} is null`;
    const operator = String(value.operator);
    return `${value.fieldName} ${declarativeOperators.get(operator) ?? operator} ${formatInlineValue(value.value)}`;
  }
  if ((value.kind === 'and' || value.kind === 'or') && Array.isArray(value.operands)) {
    return value.operands
      .map(operand => {
        const rendered = declarativePredicate(operand);
        return isRecord(operand) && (operand.kind === 'and' || operand.kind === 'or')
          ? `(${rendered})`
          : rendered;
      })
      .join(` ${value.kind} `);
  }
  if (value.kind === 'not') return `not (${declarativePredicate(value.operand)})`;
  return `${value.kind} (…)`;
};

export const formatSelectionExpression = (
  value: unknown,
  dialect: ConsoleDialect = 'ts',
): string => {
  if (dialect === 'declarative') {
    const predicate = declarativePredicate(value);
    return isRecord(value) &&
      typeof value.kind === 'string' &&
      ['predicate', 'and', 'or', 'not', 'relation-image'].includes(value.kind)
      ? `where ${predicate}`
      : predicate;
  }
  if (!isRecord(value) || typeof value.kind !== 'string') return 'selection';
  if (value.kind === 'all' || value.kind === 'none') return value.kind;
  if (value.kind === 'references' && Array.isArray(value.refs)) {
    return `byRef(${value.refs.length})`;
  }
  if (value.kind === 'relation-image' && isRecord(value.source))
    return `memberOf(${String(value.source.entityName)}.${formatSelectionExpression(value.source.expression)}.through(${JSON.stringify(value.relationName)}))`;
  if (value.kind === 'predicate' && typeof value.fieldName === 'string') {
    if (value.operator === 'in' && Array.isArray(value.values)) {
      return `where(${value.fieldName} in ${formatInlineValue(value.values)})`;
    }
    if (value.operator === 'isNull') return `where(${value.fieldName} is null)`;
    return `where(${value.fieldName} ${String(value.operator)} ${formatInlineValue(value.value)})`;
  }
  if ((value.kind === 'and' || value.kind === 'or') && Array.isArray(value.operands)) {
    const operator = value.kind === 'and' ? ' && ' : ' || ';
    const operands = value.operands
      .map(operand => formatSelectionExpression(operand))
      .map(part => (part.startsWith('where(') && part.endsWith(')') ? part.slice(6, -1) : part));
    return `where(${operands.join(operator)})`;
  }
  if (value.kind === 'not') return `not(${formatSelectionExpression(value.operand)})`;
  return `${value.kind}(…)`;
};

export const formatReadOrder = (order: unknown, dialect: ConsoleDialect = 'ts'): string => {
  if (!isRecord(order) || typeof order.fieldName !== 'string') return '';
  if (typeof order.direction !== 'string') return order.fieldName;
  const direction =
    dialect === 'declarative' && order.direction === 'asc'
      ? 'ascending'
      : dialect === 'declarative' && order.direction === 'desc'
        ? 'descending'
        : order.direction;
  return `${order.fieldName} ${direction}`;
};

export const graphReadSummary = (
  body: RecordValue,
  dialect: ConsoleDialect = 'ts',
): string | undefined => {
  if (body.kind !== 'graph-read' || !isRecord(body.selection)) return undefined;
  const entity =
    typeof body.selection.entityName === 'string' ? body.selection.entityName : 'UnknownEntity';
  const expression = body.selection.expression;
  const clauses = [
    dialect === 'ts'
      ? `${entity}.${formatSelectionExpression(expression)}`
      : isRecord(expression) && expression.kind === 'all'
        ? entity
        : `${entity} ${isRecord(expression) && expression.kind === 'none' ? 'where none' : formatSelectionExpression(expression, dialect)}`,
  ];
  if (Array.isArray(body.orderBy) && body.orderBy.length > 0) {
    const ordering = body.orderBy.map(order => formatReadOrder(order, dialect)).filter(Boolean);
    if (ordering.length > 0)
      clauses.push(`${dialect === 'ts' ? 'orderBy' : 'order by'} ${ordering.join(', ')}`);
  }
  if (typeof body.limit === 'number') clauses.push(`limit ${body.limit}`);
  if (dialect === 'declarative') {
    if (body.mode === 'run') clauses.push('many');
    else if (body.mode === 'count') clauses.push('count');
    else if (body.mode === 'get') clauses.push(body.cardinality === 'one' ? 'one' : 'first');
  }
  if (isRecord(body.view) && typeof body.view.name === 'string') {
    clauses.push(`as ${body.view.name}`);
  }
  return clauses.join(' · ');
};

const formatLocatorValue = (value: unknown) => {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value === null) return 'null';
  return JSON.stringify(value) ?? String(value);
};

const refIdentity = (value: unknown) => {
  if (!isRecord(value) || !isRecord(value.locator)) return 'unknown';
  if (Object.keys(value.locator).length === 1 && 'id' in value.locator) {
    return formatLocatorValue(value.locator.id);
  }
  return Object.entries(value.locator)
    .map(([key, item]) => `${key}: ${formatLocatorValue(item)}`)
    .join(', ');
};

export const graphCommandSummary = (body: RecordValue): string | undefined => {
  if (body.kind !== 'graph-command' || !isRecord(body.command)) return undefined;
  const command = body.command;
  if (command.kind === 'entity-mutation-command') {
    const entity = typeof command.entityName === 'string' ? command.entityName : 'Entity';
    const action = typeof command.action === 'string' ? command.action : 'mutate';
    return `${entity}.${action}`;
  }
  if (
    (command.kind === 'relationship-command' ||
      command.kind === 'many-to-many-relationship-command') &&
    isRecord(command.relation)
  ) {
    const relation =
      typeof command.relation.fieldName === 'string'
        ? command.relation.fieldName
        : typeof command.relation.relationName === 'string'
          ? command.relation.relationName
          : 'relation';
    return `${relation}.${String(command.action ?? 'change')}`;
  }
  if (command.kind === 'ordered-relationship-command' && isRecord(command.relation)) {
    const entity = String(command.relation.sourceEntityName ?? 'Entity');
    const relation = String(command.relation.relationName ?? 'relation');
    const member = refIdentity(command.member);
    const position = isRecord(command.position)
      ? command.position.before
        ? `before: ${refIdentity(command.position.before)}`
        : command.position.after
          ? `after: ${refIdentity(command.position.after)}`
          : command.position.at === 'start' || command.position.at === 'end'
            ? `at: ${command.position.at}`
            : 'destination: unknown'
      : 'destination: unknown';
    return `${entity}.${relation}.move(${member}, ${position})`;
  }
  return typeof command.kind === 'string' ? command.kind : 'Graph command';
};

const commandTarget = (value: unknown, entityName: string, dialect: ConsoleDialect) => {
  if (!isRecord(value)) return entityName;
  if (value.kind === 'entity-ref' && isRecord(value.locator)) {
    return dialect === 'declarative'
      ? `${entityName} ${JSON.stringify(value.locator)}`
      : `${entityName}.ref(${JSON.stringify(value.locator)})`;
  }
  if (value.kind === 'selection') {
    const selection = formatSelectionExpression(value.expression, dialect);
    return dialect === 'declarative' ? `${entityName} ${selection}` : `${entityName}.${selection}`;
  }
  return entityName;
};

const relationshipSelection = (value: unknown, fallbackEntity: string, dialect: ConsoleDialect) => {
  if (!isRecord(value)) return fallbackEntity;
  const entityName = typeof value.entityName === 'string' ? value.entityName : fallbackEntity;
  return commandTarget(
    isRecord(value.selection) ? { kind: 'selection', expression: value.selection } : value,
    entityName,
    dialect,
  );
};

/** Compact source-like projection of a canonical Graph Command for inspection surfaces. */
export const graphCommandText = (
  body: RecordValue,
  dialect: ConsoleDialect = 'declarative',
): string | undefined => {
  if (body.kind !== 'graph-command' || !isRecord(body.command)) return undefined;
  const command = body.command;
  if (command.kind === 'entity-mutation-command') {
    const entityName =
      typeof command.entityName === 'string' ? command.entityName : 'UnknownEntity';
    const action = typeof command.action === 'string' ? command.action : 'mutate';
    if (action === 'create')
      return dialect === 'declarative'
        ? `create ${entityName} ${JSON.stringify(command.values ?? {})}`
        : `${entityName}.create(${JSON.stringify(command.values ?? {})})`;
    const target = commandTarget(command.target, entityName, dialect);
    if (action === 'update')
      return dialect === 'declarative'
        ? `update ${target} with ${JSON.stringify(command.values ?? {})}`
        : `${target}.update(${JSON.stringify(command.values ?? {})})`;
    if (action === 'delete')
      return dialect === 'declarative' ? `delete ${target}` : `${target}.delete()`;
    return `${action} ${target}`;
  }
  if (
    (command.kind === 'relationship-command' ||
      command.kind === 'many-to-many-relationship-command') &&
    isRecord(command.relation)
  ) {
    const sourceEntity = String(command.relation.sourceEntityName ?? 'Source');
    const targetEntity = String(command.relation.targetEntityName ?? 'Target');
    const relationName = String(
      command.relation.relationName ?? command.relation.fieldName ?? 'relation',
    );
    const sources = relationshipSelection(command.sources, sourceEntity, dialect);
    const targets = relationshipSelection(command.targets, targetEntity, dialect);
    return `${String(command.action ?? 'change')} ${sourceEntity}.${relationName} · ${sources} → ${targets}`;
  }
  return graphCommandSummary(body);
};

export const semanticSummary = (
  activity: ExchangeActivity,
  dialect: ConsoleDialect = 'ts',
): string => {
  const event = activity.started ?? activity.settled;
  const body = activity.started?.request?.body;
  if (isRecord(body)) {
    if (body.kind === 'graph-read-capabilities' && typeof body.entityName === 'string')
      return `${body.entityName} read capabilities`;
    const graphRead = graphReadSummary(body, dialect);
    if (graphRead) return graphRead;
    const graphCommand = graphCommandSummary(body);
    if (graphCommand) return graphCommand;
    if (event?.family === 'operation' && typeof body.operationId === 'string') {
      return body.kind === 'check-permission'
        ? `can ${body.operationId}()`
        : `${body.operationId}()`;
    }
    if (event?.family === 'model.command' && typeof body.text === 'string') {
      const text = body.text.length > 64 ? `${body.text.slice(0, 61)}…` : body.text;
      return `Ask model · ${JSON.stringify(text)}`;
    }
  }
  return event?.family ?? 'Runtime exchange';
};

export const modelResourceUsageSummary = (activity: ExchangeActivity): string | undefined => {
  const body = activity.settled?.response?.body;
  if (!isRecord(body) || !isRecord(body.resourceEvidence)) return undefined;
  const evidence = body.resourceEvidence;
  if (evidence.visibility === 'summary') {
    const model = isRecord(evidence.model)
      ? evidence.model
      : Array.isArray(evidence.resources)
        ? evidence.resources.find(resource => isRecord(resource) && resource.kind === 'model')
        : undefined;
    if (!isRecord(model)) return undefined;
    const attempts = model.attempts;
    if (typeof attempts !== 'number') return undefined;
    return [
      attempts === 1 ? '1 call' : `${attempts} calls`,
      typeof model.totalTokens === 'number'
        ? `${model.totalTokens.toLocaleString()} tokens`
        : undefined,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  const usage =
    evidence.visibility !== 'debug'
      ? []
      : isRecord(evidence.model) && Array.isArray(evidence.model.attempts)
        ? evidence.model.attempts.filter(isRecord)
        : Array.isArray(evidence.attempts)
          ? evidence.attempts
              .filter(attempt => isRecord(attempt) && attempt.kind === 'model')
              .map(attempt =>
                isRecord(attempt) && isRecord(attempt.usage) ? attempt.usage : undefined,
              )
              .filter(isRecord)
          : [];
  if (usage.length === 0) return undefined;
  const providers = [
    ...new Set(
      usage.map(item =>
        [item.provider, item.model].filter(value => typeof value === 'string').join(' · '),
      ),
    ),
  ].filter(Boolean);
  const totals = usage.map(item => item.totalTokens);
  const totalTokens = totals.every(value => typeof value === 'number')
    ? totals.reduce<number>((total, value) => total + (value as number), 0)
    : undefined;
  return [
    providers.join(', '),
    usage.length > 1 ? `${usage.length} calls` : undefined,
    totalTokens === undefined ? undefined : `${totalTokens.toLocaleString()} tokens`,
  ]
    .filter(Boolean)
    .join(' · ');
};

export const viewFields = (view: unknown, prefix = ''): string[] => {
  if (!isRecord(view) || !isRecord(view.fields)) return [];
  return Object.entries(view.fields).flatMap(([name, field]) => {
    if (!isRecord(field)) return [`${prefix}${name}`];
    if (field.kind !== 'relation-view') return [`${prefix}${name}`];
    const nested = viewFields(field.view, `${prefix}${name}.`);
    return nested.length > 0 ? nested : [`${prefix}${name}`];
  });
};

const buildExchangeActivities = (
  events: readonly ExchangeDiagnosticEvent[],
): ExchangeActivity[] => {
  const activities = new Map<string, ExchangeActivity>();
  events.forEach(event => {
    const current = activities.get(event.exchangeId) ?? { id: event.exchangeId, at: event.at };
    activities.set(event.exchangeId, {
      ...current,
      at: Math.max(current.at, event.at),
      ...(event.kind === 'exchange.started' ? { started: event } : { settled: event }),
    });
  });
  return [...activities.values()].sort((left, right) => right.at - left.at);
};

const buildOperationProgressActivities = (
  events: readonly ObservationDiagnosticEvent[],
): OperationProgressActivity[] => {
  type MutableOperationProgressActivity = {
    id: string;
    started?: ObservationStarted;
    snapshots: ObservationSnapshot[];
    textBySequence?: Map<number, ObservationText>;
    settled?: ObservationSettled;
    at: number;
  };

  const activities = new Map<string, MutableOperationProgressActivity>();
  events.forEach(event => {
    let current = activities.get(event.observationId);
    if (!current) {
      current = { id: event.observationId, snapshots: [], at: event.at };
      activities.set(event.observationId, current);
    }
    current.at = Math.max(current.at, event.at);
    if (event.kind === 'observation.started') current.started = event;
    else if (event.kind === 'observation.snapshot') current.snapshots.push(event);
    else if (event.kind === 'observation.text') {
      current.textBySequence ??= new Map();
      current.textBySequence.set(event.sequence, event);
    } else current.settled = event;
  });
  return [...activities.values()].sort((left, right) => right.at - left.at);
};

const runKey = (run: { readonly taskId: string; readonly runId: string }) =>
  `${run.taskId}:${run.runId}`;
const terminalObservationStatuses = new Set(['completed', 'failed', 'cancelled']);

/** Reports whether a physical observer saw a terminal snapshot or terminal settlement. */
const terminalObservation = (observation: OperationProgressActivity) => {
  const latest = observation.snapshots[observation.snapshots.length - 1]?.snapshot.status;
  return (
    terminalObservationStatuses.has(latest ?? '') ||
    terminalObservationStatuses.has(observation.settled?.outcome ?? '')
  );
};

/** Selects the most complete physical observation as the visible timeline for one Task run. */
const preferredRunObservation = (
  left: OperationProgressActivity,
  right: OperationProgressActivity,
) => {
  const terminalDifference = Number(terminalObservation(right)) - Number(terminalObservation(left));
  if (terminalDifference !== 0) return terminalDifference > 0 ? right : left;
  const snapshotDifference = right.snapshots.length - left.snapshots.length;
  if (snapshotDifference !== 0) return snapshotDifference > 0 ? right : left;
  return right.at > left.at ? right : left;
};

const exchangeTaskRun = (
  activity: ExchangeActivity,
): { readonly taskId: string; readonly runId: string } | undefined => {
  const body = activity.settled?.response?.body;
  if (!isRecord(body) || !isRecord(body.result)) return undefined;
  if (body.kind === 'model-command-result' && body.result.status === 'pending') {
    const run = body.result.run;
    return isRecord(run) && typeof run.taskId === 'string' && typeof run.runId === 'string'
      ? { taskId: run.taskId, runId: run.runId }
      : undefined;
  }
  if (body.kind !== 'invocation-result') return undefined;
  const value =
    body.result.ok === true && isRecord(body.result.value) ? body.result.value : undefined;
  return value && typeof value.taskId === 'string' && typeof value.runId === 'string'
    ? { taskId: value.taskId, runId: value.runId }
    : undefined;
};

const isSuccessfulDurableControlExchange = (activity: ExchangeActivity) => {
  const event = activity.started ?? activity.settled;
  const body = activity.started?.request?.body;
  return (
    event?.family === 'durable.operation' &&
    activity.settled?.outcome === 'success' &&
    isRecord(body) &&
    (body.kind === 'respond' || body.kind === 'inspect')
  );
};

const durableControlRun = (
  activity: ExchangeActivity,
): { readonly taskId: string; readonly runId: string } | undefined => {
  const event = activity.started ?? activity.settled;
  const body = activity.started?.request?.body;
  if (
    event?.family !== 'durable.operation' ||
    !isRecord(body) ||
    (body.kind !== 'respond' && body.kind !== 'inspect') ||
    !isRecord(body.run)
  )
    return undefined;
  return typeof body.run.taskId === 'string' && typeof body.run.runId === 'string'
    ? { taskId: body.run.taskId, runId: body.run.runId }
    : undefined;
};

const graphReadRefreshCause = (activity: ExchangeActivity) => {
  const event = activity.started ?? activity.settled;
  const body = activity.settled?.response?.body;
  if (
    event?.family !== 'graph.read' ||
    !isRecord(body) ||
    body.kind !== 'graph-read-result' ||
    !isRecord(body.causedBy) ||
    body.causedBy.kind !== 'committed-mutations' ||
    !Array.isArray(body.causedBy.commitIds)
  )
    return undefined;
  return {
    commitIds: body.causedBy.commitIds.filter((id): id is string => typeof id === 'string'),
    overflow: body.causedBy.overflow === true,
    rowCount: Array.isArray(body.value) ? body.value.length : undefined,
  };
};

const hasObservationTimeline = ({ started, snapshots, settled }: OperationProgressActivity) =>
  (started ?? snapshots[0] ?? settled) !== undefined;

const preferredRunActivity = (
  observations: readonly OperationProgressActivity[],
): OperationProgressActivity => {
  const timelines = observations.filter(hasObservationTimeline);
  const preferred = (timelines.length ? timelines : observations).reduce((current, candidate) =>
    preferredRunObservation(current, candidate),
  );
  const relatedText = observations
    .filter(observation => observation.id !== preferred.id)
    .flatMap(observation => [...(observation.textBySequence?.values() ?? [])])
    .sort((left, right) => left.at - right.at || left.sequence - right.sequence);
  return relatedText.length ? { ...preferred, relatedText } : preferred;
};

const correlateActivity = (
  exchanges: readonly ExchangeActivity[],
  observations: readonly OperationProgressActivity[],
): ActivityEntry[] => {
  const observationsByRun = new Map<string, OperationProgressActivity[]>();
  observations.forEach(observation => {
    const event =
      observation.started ??
      observation.snapshots[0] ??
      observation.settled ??
      observation.textBySequence?.values().next().value;
    if (!event) return;
    const key = runKey(event.run);
    const grouped = observationsByRun.get(key);
    if (grouped) grouped.push(observation);
    else observationsByRun.set(key, [observation]);
  });
  const attached = new Set<string>();
  const exchangeEntries = exchanges.map<ActivityEntry>(exchange => {
    const run = exchangeTaskRun(exchange);
    const runObservations = run ? observationsByRun.get(runKey(run)) : undefined;
    const observation = runObservations ? preferredRunActivity(runObservations) : undefined;
    runObservations?.forEach(candidate => attached.add(candidate.id));
    return {
      kind: 'exchange',
      id: `exchange:${exchange.id}`,
      at: Math.max(exchange.at, observation?.at ?? 0),
      exchange,
      ...(observation ? { observation } : {}),
    };
  });
  const observationEntries = [...observationsByRun.values()]
    .filter(
      group =>
        group.some(hasObservationTimeline) &&
        !group.some(observation => attached.has(observation.id)),
    )
    .map(preferredRunActivity)
    .map<ActivityEntry>(observation => ({
      kind: 'observation',
      id: `observation:${observation.id}`,
      at: observation.at,
      observation,
    }));
  return [...exchangeEntries, ...observationEntries].sort((left, right) => right.at - left.at);
};

export const buildActivityEntries = (events: readonly OntahiDiagnosticEvent[]): ActivityEntry[] => {
  const graphObservations = buildGraphObservationActivities(
    events.filter((event): event is GraphObservationDiagnosticEvent =>
      event.kind.startsWith('graph-observation.'),
    ),
  );
  const exchanges = buildExchangeActivities(
    events.filter((event): event is ExchangeDiagnosticEvent => event.kind.startsWith('exchange.')),
  );
  const controls = exchanges.filter(isSuccessfulDurableControlExchange);
  const primary = correlateActivity(
    exchanges.filter(activity => !isSuccessfulDurableControlExchange(activity)),
    buildOperationProgressActivities(
      events.filter((event): event is ObservationDiagnosticEvent =>
        event.kind.startsWith('observation.'),
      ),
    ),
  );
  const entryByRun = new Map<string, ActivityEntry>();
  primary.forEach(entry => {
    const run =
      entry.kind === 'exchange'
        ? exchangeTaskRun(entry.exchange)
        : entry.observation
          ? (
              entry.observation.started ??
              entry.observation.snapshots[0] ??
              entry.observation.settled
            )?.run
          : undefined;
    if (run) entryByRun.set(runKey(run), entry);
  });
  const eventDeliveriesByEntry = new Map<string, unknown[]>();
  events
    .filter(
      (
        event,
      ): event is Extract<
        EventObservationDiagnosticEvent,
        { kind: 'event-observation.delivery' }
      > => event.kind === 'event-observation.delivery',
    )
    .forEach(event => {
      const taskRun = event.taskRun;
      if (!taskRun) return;
      const entry = entryByRun.get(runKey(taskRun));
      if (!entry) return;
      eventDeliveriesByEntry.set(entry.id, [
        ...(eventDeliveriesByEntry.get(entry.id) ?? []),
        event.delivery ?? {
          kind: 'event-delivery',
          occurrence: {
            kind: 'event-occurrence',
            occurrenceId: event.occurrenceId,
            eventId: event.eventId,
            eventVersion: event.eventVersion,
            causation: { kind: 'operation', scope: taskRun.taskId, taskRun },
          },
        },
      ]);
    });
  const commitEntry = new Map<string, string>();
  const commitIdByEntry = new Map<string, string>();
  primary.forEach(entry => {
    const exchangeCommitId =
      entry.kind === 'exchange'
        ? entry.exchange.settled?.response?.metadata?.mutationCommitId
        : undefined;
    const durableCommitId = entry.observation?.snapshots
      .slice()
      .reverse()
      .find(snapshot => snapshot.snapshot.mutationCommitId)?.snapshot.mutationCommitId;
    const commitId = exchangeCommitId ?? durableCommitId;
    if (commitId) {
      commitEntry.set(commitId, entry.id);
      commitIdByEntry.set(entry.id, commitId);
    }
  });
  controls.forEach(control => {
    const run = durableControlRun(control);
    const commitId = control.settled?.response?.metadata?.mutationCommitId;
    const entry = run ? entryByRun.get(runKey(run)) : undefined;
    if (commitId && entry) {
      commitEntry.set(commitId, entry.id);
      commitIdByEntry.set(entry.id, commitId);
    }
  });
  const refreshesByEntry = new Map<string, DerivedGraphRefresh[]>();
  const internalExchangesByEntry = new Map<string, ExchangeActivity[]>();
  const internalGraphObservationsByEntry = new Map<string, GraphObservationActivity[]>();
  controls.forEach(control => {
    const run = durableControlRun(control);
    const entry = run ? entryByRun.get(runKey(run)) : undefined;
    if (!entry) return;
    internalExchangesByEntry.set(entry.id, [
      ...(internalExchangesByEntry.get(entry.id) ?? []),
      control,
    ]);
  });
  const groupedPrimaryEntries = new Set<string>();
  primary.forEach(candidate => {
    if (candidate.kind !== 'exchange') return;
    const cause = graphReadRefreshCause(candidate.exchange);
    if (!cause) return;
    const entryIds = new Set(
      cause.commitIds.map(commitId => commitEntry.get(commitId)).filter(Boolean) as string[],
    );
    entryIds.forEach(entryId => {
      if (entryId === candidate.id) return;
      groupedPrimaryEntries.add(candidate.id);
      const refreshes = refreshesByEntry.get(entryId) ?? [];
      refreshes.push({
        id: candidate.exchange.id,
        source: 'exchange',
        request: candidate.exchange.started?.request?.body,
        transportId:
          (candidate.exchange.started ?? candidate.exchange.settled)?.transportId ?? 'unknown',
        ...(candidate.exchange.settled
          ? { durationMs: candidate.exchange.settled.durationMs }
          : {}),
        at: candidate.at,
        ...(cause.rowCount === undefined ? {} : { rowCount: cause.rowCount }),
        overflow: cause.overflow,
      });
      refreshesByEntry.set(entryId, refreshes);
      internalExchangesByEntry.set(entryId, [
        ...(internalExchangesByEntry.get(entryId) ?? []),
        candidate.exchange,
      ]);
    });
  });
  const groupedGraphObservations = new Set<string>();
  graphObservations.forEach(observation =>
    observation.snapshots.forEach(snapshot => {
      const causedBy = snapshot.causedBy;
      causedBy?.commitIds.forEach(commitId => {
        const entryId = commitEntry.get(commitId);
        if (!entryId) return;
        groupedGraphObservations.add(observation.id);
        const internalObservations = internalGraphObservationsByEntry.get(entryId) ?? [];
        if (!internalObservations.some(item => item.id === observation.id)) {
          internalGraphObservationsByEntry.set(entryId, [...internalObservations, observation]);
        }
        const refreshes = refreshesByEntry.get(entryId) ?? [];
        if (
          !refreshes.some(
            item =>
              item.source === 'observation' &&
              item.id === observation.id &&
              item.sequence === snapshot.sequence,
          )
        ) {
          refreshes.push({
            id: observation.id,
            source: 'observation',
            request: graphObservationEvent(observation)?.request,
            transportId: graphObservationEvent(observation)?.transportId ?? 'unknown',
            sequence: snapshot.sequence,
            at: snapshot.at,
            ...(snapshot.rowCount === undefined ? {} : { rowCount: snapshot.rowCount }),
            overflow: causedBy.overflow,
          });
          refreshesByEntry.set(entryId, refreshes);
        }
      });
    }),
  );
  const entries = primary
    .filter(entry => !groupedPrimaryEntries.has(entry.id))
    .map(entry => {
      const derivedRefreshes = refreshesByEntry.get(entry.id);
      const mutationCommitId = commitIdByEntry.get(entry.id);
      const internalExchanges = internalExchangesByEntry.get(entry.id);
      const internalGraphObservations = internalGraphObservationsByEntry.get(entry.id);
      const eventDeliveries = eventDeliveriesByEntry.get(entry.id);
      return {
        ...entry,
        ...(derivedRefreshes ? { derivedRefreshes } : {}),
        ...(mutationCommitId ? { mutationCommitId } : {}),
        ...(internalExchanges ? { internalExchanges } : {}),
        ...(internalGraphObservations ? { internalGraphObservations } : {}),
        ...(eventDeliveries ? { eventDeliveries } : {}),
      };
    });
  const semanticEntries: ActivityEntry[] = [
    ...entries,
    ...graphObservations
      .filter(graphObservation => !groupedGraphObservations.has(graphObservation.id))
      .map(graphObservation => ({
        kind: 'graph-observation' as const,
        id: `graph-observation:${graphObservation.id}`,
        at: graphObservation.at,
        graphObservation,
      })),
  ];
  return semanticEntries.sort((left, right) => right.at - left.at);
};

export const activityEntryEvent = (entry: ActivityEntry) =>
  entry.kind === 'graph-observation'
    ? graphObservationEvent(entry.graphObservation)
    : entry.kind === 'exchange'
      ? (entry.exchange.settled ?? entry.exchange.started)
      : (entry.observation.settled ??
        entry.observation.snapshots[entry.observation.snapshots.length - 1] ??
        entry.observation.started);

export const activityEntryOutcome = (entry: ActivityEntry): RuntimeDiagnosticOutcome | 'pending' =>
  (entry.kind === 'graph-observation' ? entry.graphObservation.settled?.outcome : undefined) ??
  entry.observation?.settled?.outcome ??
  (entry.kind === 'exchange' ? entry.exchange.settled?.outcome : undefined) ??
  'pending';

export const activityEntryTitle = (entry: ActivityEntry, dialect: ConsoleDialect = 'ts') => {
  if (entry.kind === 'graph-observation') {
    const request = graphObservationEvent(entry.graphObservation)?.request;
    return `${isRecord(request) ? (graphReadSummary(request, dialect) ?? 'Graph read') : 'Graph read'} · observe`;
  }
  if (entry.kind === 'exchange') return semanticSummary(entry.exchange, dialect);
  const event =
    entry.observation.settled ??
    entry.observation.snapshots[entry.observation.snapshots.length - 1] ??
    entry.observation.started;
  return event ? `${event.run.taskId}()` : 'Runtime activity';
};
