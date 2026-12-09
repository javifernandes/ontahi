import {
  entityRefsEqual,
  type AnyEntityDefinition,
  type AnyGraphObjectDefinition,
  type GraphCommandDispatchResponse,
  type GraphCommandRequest,
  type GraphReadDispatchResponse,
  type GraphReadRequest,
} from '../../../../data-graph/index.js';
import { isJsonValue, type JsonValue } from '../../../../value/json.js';
import { isRecord } from '../../../../value/object.js';
import type {
  ModelCommandRequest,
  ModelCommandResult,
  ModelResourceUsage,
  TaskInputValue,
} from '../../../contracts.js';
import type { OperationInvokeRequest } from '../../../operation-invocation.js';
import type { OntahiApplication } from '../../application.js';
import { createOperationInvocationDispatcher } from '../../operation-invocation.js';
import { withSemanticExecutionActivity } from '../../semantic-execution.js';
import {
  continueModelOperationApplication,
  modelOperationApplicationEntityChoices,
  modelOperationApplicationEntityMatches,
  resolveModelOperationApplication,
  submitModelOperationApplicationInput,
  type ModelOperationApplicationChoice,
  type ModelOperationApplicationInput,
  type ModelOperationApplicationProposal,
} from '../application/operation.js';
import {
  interpretModelRequest,
  validateModelInvocation,
  ModelInterpretationError,
  type ModelProvider,
  type ModelOperationExposure,
} from '../interpretation.js';
import {
  modelGraphReadApplicationEntityMatches,
  resolveModelGraphReadApplication,
  type ModelEntityCandidate,
  type ModelEntityMatchRequest,
  type ModelGraphReadApplicationProposal,
} from '../read/application.js';
import {
  resolveModelGraphRead,
  type ModelGraphReadExposure,
  type ModelGraphReadResult,
} from '../read/graph.js';

import {
  modelGraphCommandApplicationEntityMatches,
  resolveModelGraphCommandApplication,
  type ModelGraphCommandApplicationProposal,
} from './application.js';
import { resolveModelGraphCommand, type ModelGraphCommandExposure } from './graph.js';

export type ModelCommandBinding = Omit<ModelOperationExposure, 'operationId' | 'description'> & {
  /** Override only when the exposed arguments narrow the operation's advertised behavior. */
  description?: string;
  message?: (input: Record<string, unknown>) => string;
  /** Explicitly select what can be shared with the caller after the operation succeeds. */
  present?: (output: unknown) => { message: string; operationOutput?: JsonValue } | undefined;
};
export type ModelCommandScope = {
  context?: unknown;
  /** Authorized, already-disclosed entities that may satisfy model-proposed Ref holes. */
  entityCandidates?: readonly ModelEntityCandidate[];
  bindings?: Readonly<Record<string, ModelCommandBinding>>;
  reads?: readonly ModelGraphReadExposure[];
  commands?: readonly ModelGraphCommandExposure[];
  unresolved?: string;
};
export type ModelCommandCanonicalRequest =
  | GraphReadRequest
  | GraphCommandRequest
  | OperationInvokeRequest;
export type ModelCommandPreparation = (
  | ModelCommandResult<ModelCommandCanonicalRequest, ModelGraphReadResult>
  | {
      status: 'choice';
      prompt: string;
      options: ReadonlyArray<{
        id: string;
        label: string;
        request: ModelCommandCanonicalRequest;
      }>;
    }
  | { status: 'application-choice'; choice: ModelOperationApplicationChoice }
  | { status: 'application-input'; input: ModelOperationApplicationInput }
  | { status: 'proposed'; request: ModelCommandCanonicalRequest }
) & { readonly resourceUsage?: readonly ModelResourceUsage[] };
export type ModelCommandRuntime = {
  submit(
    request: ModelCommandRequest,
    signal: AbortSignal,
  ): Promise<ModelCommandResult<ModelCommandCanonicalRequest, ModelGraphReadResult>>;
};
export type PreparedModelCommandRuntime = ModelCommandRuntime & {
  prepare(request: ModelCommandRequest, signal: AbortSignal): Promise<ModelCommandPreparation>;
  execute(
    request: ModelCommandRequest,
    proposal: ModelCommandCanonicalRequest,
    signal: AbortSignal,
    context?: { kind: 'proposal' | 'choice-option' },
  ): Promise<ModelCommandResult<ModelCommandCanonicalRequest, ModelGraphReadResult>>;
  continueApplication(
    request: ModelCommandRequest,
    choice: ModelOperationApplicationChoice,
    optionId: string,
    signal: AbortSignal,
  ): Promise<ModelCommandPreparation>;
  submitApplicationInput(
    request: ModelCommandRequest,
    input: ModelOperationApplicationInput,
    value: TaskInputValue,
    signal: AbortSignal,
  ): Promise<ModelCommandPreparation>;
};

export type CreateModelCommandRuntimeOptions = {
  application: OntahiApplication;
  graphEntities?: readonly AnyEntityDefinition[];
  resolveEntityMatch?: (
    request: { target: AnyEntityDefinition; text: string },
    signal: AbortSignal,
  ) => Promise<
    | { status: 'matched'; candidates: readonly ModelEntityCandidate[] }
    | { status: 'unresolved'; reason: string }
  >;
  provider: ModelProvider;
  authorize: () => void | Promise<void>;
  scope: (request: ModelCommandRequest, signal: AbortSignal) => Promise<ModelCommandScope>;
  dispatchRead?: (
    request: GraphReadRequest,
    signal: AbortSignal,
  ) => Promise<GraphReadDispatchResponse>;
  dispatchCommand?: (
    request: GraphCommandRequest,
    signal: AbortSignal,
  ) => Promise<GraphCommandDispatchResponse>;
  instructions?: string;
  maxContextCharacters?: number;
  /** Localize capability presentation without asking the model to invent descriptions. */
  formatHelp?: (descriptions: readonly string[], request: ModelCommandRequest) => string;
};

const resolveApplicationEntityCandidates = async (
  matches: readonly ModelEntityMatchRequest[],
  initial: readonly ModelEntityCandidate[],
  resolveEntityMatch: CreateModelCommandRuntimeOptions['resolveEntityMatch'],
  signal: AbortSignal,
): Promise<
  | { readonly status: 'matched'; readonly candidates: readonly ModelEntityCandidate[] }
  | { readonly status: 'unresolved'; readonly message: string }
> => {
  const candidates = [...initial];
  if (resolveEntityMatch)
    for (const match of matches) {
      const result = await resolveEntityMatch(
        { target: match.target, text: match.match.text },
        signal,
      );
      if (result.status === 'unresolved') return { status: 'unresolved', message: result.reason };
      candidates.push(...result.candidates);
    }
  return {
    status: 'matched',
    candidates: candidates.filter(
      (candidate, index, all) =>
        all.findIndex(item => entityRefsEqual(item.ref, candidate.ref)) === index,
    ),
  };
};

const modelApplicationValidationReason = <
  TRequest,
  TExposure extends {
    validate(request: TRequest): string | undefined;
  },
>(
  requests: readonly TRequest[],
  exposures: readonly TExposure[],
  resolveExposure: (request: TRequest, exposures: readonly TExposure[]) => TExposure,
): string | undefined => {
  for (const request of requests) {
    let exposure: TExposure;
    try {
      exposure = resolveExposure(request, exposures);
    } catch (error) {
      if (error instanceof ModelInterpretationError && error.code === 'proposal_out_of_scope')
        return error.message;
      throw error;
    }
    const reason = exposure.validate(request);
    if (reason) return reason;
  }
  return undefined;
};

/** Runtime entry point for graph instructions. The host supplies a disclosure scope;
 * reflected graph affordances and optional Operations supply canonical contracts. */
export const createModelCommandRuntime = ({
  application,
  provider,
  authorize,
  scope,
  instructions,
  maxContextCharacters,
  formatHelp,
  dispatchRead,
  dispatchCommand,
  graphEntities = [],
  resolveEntityMatch,
}: CreateModelCommandRuntimeOptions): PreparedModelCommandRuntime => {
  const resolveOperation = (id: string) => application.resolveOperation(id);
  const dispatch = createOperationInvocationDispatcher(application);
  const catalog = (current: ModelCommandScope): ModelOperationExposure[] =>
    Object.entries(current.bindings ?? {}).map(([operationId, binding]) => {
      const operation = resolveOperation(operationId);
      if (!operation)
        throw new ModelInterpretationError(
          'command_unavailable',
          `Missing operation ${operationId}.`,
        );
      return {
        ...binding,
        operationId,
        description:
          binding.description ?? operation.description ?? 'Action description unavailable.',
      };
    });
  const validateRequest = (request: ModelCommandRequest) => {
    if (
      !isRecord(request) ||
      typeof request.text !== 'string' ||
      !request.text.trim() ||
      request.text.length > 2000 ||
      Object.keys(request).some(key => key !== 'text' && key !== 'context' && key !== 'language')
    )
      throw new ModelInterpretationError(
        'command_invalid',
        'Write a request between 1 and 2,000 characters.',
      );
    if (request.language !== undefined) {
      try {
        if (
          typeof request.language !== 'string' ||
          request.language.length > 64 ||
          Intl.getCanonicalLocales(request.language).length !== 1
        )
          throw new Error('Invalid language');
      } catch {
        throw new ModelInterpretationError('command_invalid', 'Choose a valid response language.');
      }
    }
  };

  const prepareValue = async (
    request: ModelCommandRequest,
    signal: AbortSignal,
    reportUsage: (usage: ModelResourceUsage) => void,
  ): Promise<ModelCommandPreparation> => {
    validateRequest(request);
    await authorize();
    signal.throwIfAborted();
    const initial = await scope(request, signal);
    if (initial.unresolved) return { status: 'unresolved', message: initial.unresolved };
    const proposal = await interpretModelRequest({
      provider,
      operations: catalog(initial),
      reads: initial.reads,
      commands: initial.commands,
      resolveOperation,
      context: initial.context,
      prompt: request.text,
      signal,
      reportUsage,
      maxContextCharacters,
      instructions: [
        instructions,
        request.language
          ? `Write any user-facing reason in ${request.language}, regardless of the request's language.`
          : '',
      ]
        .filter(Boolean)
        .join('\n'),
    });
    if (proposal.status === 'resolved') return { status: 'proposed', request: proposal.request };
    if (proposal.status === 'choice') return proposal;
    if (proposal.status === 'application') {
      if (proposal.application.kind === 'operation-application') {
        const operationProposal = proposal as typeof proposal & ModelOperationApplicationProposal;
        if (
          !catalog(initial).some(
            item => item.operationId === operationProposal.application.operationId,
          )
        )
          return { status: 'unresolved', message: 'Operation is outside the configured scope.' };
        if (initial.bindings?.[operationProposal.application.operationId]?.boundInput) {
          return {
            status: 'unresolved',
            message: 'This operation requires no input from the chat.',
          };
        }
        const operation = resolveOperation(operationProposal.application.operationId);
        if (!operation || operation.input.kind !== 'schema.object')
          return { status: 'unresolved', message: 'Operation is outside the configured scope.' };
        const operationInput = operation.input as AnyGraphObjectDefinition;
        const matches = modelOperationApplicationEntityMatches(operationProposal, {
          id: operationProposal.application.operationId,
          input: operationInput,
        });
        const choices = modelOperationApplicationEntityChoices(operationProposal, {
          id: operationProposal.application.operationId,
          input: operationInput,
        });
        if (!matches || !choices || (matches.length > 0 && !resolveEntityMatch))
          return {
            status: 'unresolved',
            message: 'The proposed operation has an unsupported Hole.',
          };
        const candidates: Record<string, readonly ModelEntityCandidate[]> = {};
        for (const match of matches) {
          const result = await resolveEntityMatch!(
            { target: match.target, text: match.text },
            signal,
          );
          if (result.status === 'unresolved')
            return { status: 'unresolved', message: result.reason };
          candidates[match.holeId] = result.candidates;
        }
        for (const choice of choices) {
          candidates[choice.holeId] = (initial.entityCandidates ?? []).filter(
            candidate => candidate.ref.entityName === choice.target.name,
          );
        }
        const resolved = resolveModelOperationApplication(
          operationProposal,
          { id: operationProposal.application.operationId, input: operationInput },
          candidates,
        );
        if (resolved.status === 'unresolved')
          return { status: 'unresolved', message: resolved.reason };
        if (resolved.status === 'choice') return { status: 'application-choice', choice: resolved };
        if (resolved.status === 'input') return { status: 'application-input', input: resolved };
        const reason = validateModelInvocation(
          resolved.request,
          catalog(initial),
          resolveOperation,
          {
            kind: 'proposal',
          },
        );
        return reason
          ? { status: 'unresolved', message: reason }
          : { status: 'proposed', request: resolved.request };
      }
      if (proposal.application.kind === 'graph-command-application') {
        const commandProposal = proposal as typeof proposal & ModelGraphCommandApplicationProposal;
        const matches = modelGraphCommandApplicationEntityMatches(commandProposal, graphEntities);
        if (!matches)
          return {
            status: 'unresolved',
            message: 'The proposed command has an unsupported Hole.',
          };
        const entityCandidates = await resolveApplicationEntityCandidates(
          matches,
          initial.entityCandidates ?? [],
          resolveEntityMatch,
          signal,
        );
        if (entityCandidates.status === 'unresolved') return entityCandidates;
        const resolved = resolveModelGraphCommandApplication({
          proposal: commandProposal,
          entities: graphEntities,
          candidates: entityCandidates.candidates,
        });
        if (resolved.status === 'unresolved')
          return { status: 'unresolved', message: resolved.reason };
        const candidates =
          resolved.status === 'resolved'
            ? [resolved.request]
            : resolved.options.map(option => option.request);
        const reason = modelApplicationValidationReason(
          candidates,
          initial.commands ?? [],
          resolveModelGraphCommand,
        );
        if (reason) return { status: 'unresolved', message: reason };
        return resolved.status === 'resolved'
          ? { status: 'proposed', request: resolved.request }
          : resolved;
      }
      const readProposal = proposal as typeof proposal & ModelGraphReadApplicationProposal;
      const matches = modelGraphReadApplicationEntityMatches(readProposal, graphEntities);
      if (!matches)
        return { status: 'unresolved', message: 'The proposed read has an unsupported Hole.' };
      const entityCandidates = await resolveApplicationEntityCandidates(
        matches,
        initial.entityCandidates ?? [],
        resolveEntityMatch,
        signal,
      );
      if (entityCandidates.status === 'unresolved') return entityCandidates;
      const resolved = resolveModelGraphReadApplication({
        proposal: readProposal,
        entities: graphEntities,
        candidates: entityCandidates.candidates,
      });
      if (resolved.status === 'unresolved')
        return { status: 'unresolved', message: resolved.reason };
      const candidates =
        resolved.status === 'resolved'
          ? [resolved.request]
          : resolved.options.map(option => option.request);
      const reason = modelApplicationValidationReason(
        candidates,
        initial.reads ?? [],
        resolveModelGraphRead,
      );
      if (reason) return { status: 'unresolved', message: reason };
      return resolved.status === 'resolved'
        ? { status: 'proposed', request: resolved.request }
        : resolved;
    }
    await authorize();
    signal.throwIfAborted();
    if (proposal.status === 'help')
      return {
        status: 'answered',
        message:
          formatHelp?.(
            [
              ...catalog(initial).map(op => op.description),
              ...(initial.reads ?? []).map(read => read.description),
              ...(initial.commands ?? []).map(command => command.description),
            ],
            request,
          ) ??
          `You can:\n${[
            ...catalog(initial).map(op => op.description),
            ...(initial.reads ?? []).map(read => read.description),
            ...(initial.commands ?? []).map(command => command.description),
          ]
            .map(description => `• ${description}`)
            .join('\n')}`,
      };
    return { status: 'unresolved', message: proposal.reason };
  };

  const prepare: PreparedModelCommandRuntime['prepare'] = async (request, signal) => {
    const resourceUsage: ModelResourceUsage[] = [];
    const prepared = await withSemanticExecutionActivity(
      { kind: 'intent-resolution', id: 'ontahi.model-command' },
      () => prepareValue(request, signal, usage => resourceUsage.push(usage)),
    );
    return resourceUsage.length === 0 ? prepared : { ...prepared, resourceUsage };
  };

  const continueApplication: PreparedModelCommandRuntime['continueApplication'] = async (
    request,
    choice,
    optionId,
    signal,
  ) => {
    validateRequest(request);
    await authorize();
    signal.throwIfAborted();
    const current = await scope(request, signal);
    if (current.unresolved) return { status: 'unresolved', message: current.unresolved };
    if (
      !catalog(current).some(item => item.operationId === choice.proposal.application.operationId)
    )
      return { status: 'unresolved', message: 'Operation is outside the configured scope.' };
    const operation = resolveOperation(choice.proposal.application.operationId);
    if (!operation || operation.input.kind !== 'schema.object')
      return { status: 'unresolved', message: 'Operation is outside the configured scope.' };
    const resolved = continueModelOperationApplication(
      choice,
      {
        id: choice.proposal.application.operationId,
        input: operation.input as AnyGraphObjectDefinition,
      },
      optionId,
    );
    if (resolved.status === 'unresolved') return { status: 'unresolved', message: resolved.reason };
    if (resolved.status === 'choice') return { status: 'application-choice', choice: resolved };
    if (resolved.status === 'input') return { status: 'application-input', input: resolved };
    const reason = validateModelInvocation(resolved.request, catalog(current), resolveOperation, {
      kind: 'choice-option',
    });
    return reason
      ? { status: 'unresolved', message: reason }
      : { status: 'proposed', request: resolved.request };
  };

  const submitApplicationInput: PreparedModelCommandRuntime['submitApplicationInput'] = async (
    request,
    input,
    value,
    signal,
  ) => {
    validateRequest(request);
    await authorize();
    signal.throwIfAborted();
    const current = await scope(request, signal);
    if (current.unresolved) return { status: 'unresolved', message: current.unresolved };
    if (!catalog(current).some(item => item.operationId === input.proposal.application.operationId))
      return { status: 'unresolved', message: 'Operation is outside the configured scope.' };
    const operation = resolveOperation(input.proposal.application.operationId);
    if (!operation || operation.input.kind !== 'schema.object')
      return { status: 'unresolved', message: 'Operation is outside the configured scope.' };
    const resolved = submitModelOperationApplicationInput(
      input,
      {
        id: input.proposal.application.operationId,
        input: operation.input as AnyGraphObjectDefinition,
      },
      value,
    );
    if (resolved.status === 'unresolved') return { status: 'unresolved', message: resolved.reason };
    if (resolved.status === 'choice') return { status: 'application-choice', choice: resolved };
    if (resolved.status === 'input') return { status: 'application-input', input: resolved };
    const reason = validateModelInvocation(resolved.request, catalog(current), resolveOperation, {
      kind: 'choice-option',
    });
    return reason
      ? { status: 'unresolved', message: reason }
      : { status: 'proposed', request: resolved.request };
  };

  const execute: PreparedModelCommandRuntime['execute'] = async (
    request,
    proposal,
    signal,
    validation = { kind: 'proposal' },
  ) => {
    validateRequest(request);
    await authorize();
    signal.throwIfAborted();
    if (proposal.kind === 'graph-read') {
      if (!dispatchRead)
        throw new ModelInterpretationError(
          'command_unavailable',
          'Graph reads are not configured.',
        );
      const fresh = await scope(request, signal);
      if (fresh.unresolved) return { status: 'unresolved', message: fresh.unresolved };
      const exposure = resolveModelGraphRead(proposal, fresh.reads ?? []);
      const reason = exposure.validate(proposal);
      if (reason) return { status: 'unresolved', message: reason };
      signal.throwIfAborted();
      const response = await dispatchRead(proposal, signal);
      if (response.kind !== 'graph-read-result' || !isJsonValue(response.value))
        throw new ModelInterpretationError(
          'command_execution_failed',
          response.kind === 'protocol-error'
            ? response.error.message
            : 'The graph read was rejected.',
        );
      const readResponse: ModelGraphReadResult = {
        kind: 'graph-read-result',
        value: response.value,
        ...(response.capabilities === undefined ? {} : { capabilities: response.capabilities }),
      };
      return {
        status: 'executed',
        message: exposure.message?.(readResponse, proposal) ?? 'Read completed.',
        request: proposal,
        response: readResponse,
      };
    }
    if (proposal.kind === 'graph-command') {
      if (!dispatchCommand)
        throw new ModelInterpretationError(
          'command_unavailable',
          'Graph commands are not configured.',
        );
      const fresh = await scope(request, signal);
      if (fresh.unresolved) return { status: 'unresolved', message: fresh.unresolved };
      const exposure = resolveModelGraphCommand(proposal, fresh.commands ?? []);
      const reason = exposure.validate(proposal, validation);
      if (reason) return { status: 'unresolved', message: reason };
      signal.throwIfAborted();
      const result = await dispatchCommand(proposal, signal);
      if (result.kind !== 'graph-command-result')
        throw new ModelInterpretationError(
          'command_execution_failed',
          'The graph command was rejected.',
        );
      return {
        status: 'executed',
        message: exposure.message?.(proposal) ?? 'Updated.',
        request: proposal,
      };
    }
    const current = await scope(request, signal);
    if (current.unresolved) return { status: 'unresolved', message: current.unresolved };
    const reason = validateModelInvocation(
      proposal,
      catalog(current),
      resolveOperation,
      validation,
    );
    if (reason) return { status: 'unresolved', message: reason };
    signal.throwIfAborted();
    const binding = current.bindings?.[proposal.operationId];
    const invocation = binding?.boundInput ? { ...proposal, input: binding.boundInput } : proposal;
    const result = await dispatch(invocation);
    if (result.kind !== 'invocation-result' || !result.result.ok)
      throw new ModelInterpretationError(
        'command_execution_failed',
        result.kind === 'invocation-result' && !result.result.ok
          ? (result.result.message ?? 'The operation failed.')
          : 'Operation unavailable.',
      );
    const operation = resolveOperation(proposal.operationId);
    if (operation?.durable) {
      const run = result.result.value;
      if (!isRecord(run) || typeof run.taskId !== 'string' || typeof run.runId !== 'string')
        throw new ModelInterpretationError(
          'command_execution_failed',
          'The durable Operation did not return a Task run.',
        );
      return {
        status: 'started',
        message:
          current.bindings?.[proposal.operationId]?.message?.(
            invocation.input as Record<string, unknown>,
          ) ?? 'Operation started.',
        request: invocation,
        run: { taskId: run.taskId, runId: run.runId },
      };
    }
    const presentation = binding?.present?.(result.result.value);
    return {
      status: 'executed',
      message:
        presentation?.message ??
        binding?.message?.(invocation.input as Record<string, unknown>) ??
        'Operation completed.',
      request: invocation,
      ...(presentation?.operationOutput === undefined
        ? {}
        : { operationOutput: presentation.operationOutput }),
    };
  };

  return {
    prepare,
    continueApplication,
    submitApplicationInput,
    execute,
    submit: async (request, signal) => {
      const prepared = await prepare(request, signal);
      if (prepared.status === 'proposed') {
        const result = await execute(request, prepared.request, signal);
        return prepared.resourceUsage
          ? { ...result, resourceUsage: prepared.resourceUsage }
          : result;
      }
      if (
        prepared.status === 'choice' ||
        prepared.status === 'application-choice' ||
        prepared.status === 'application-input'
      )
        return {
          status: 'unresolved',
          message:
            prepared.status === 'choice'
              ? prepared.prompt
              : prepared.status === 'application-choice'
                ? prepared.choice.prompt
                : prepared.input.prompt,
          ...(prepared.resourceUsage ? { resourceUsage: prepared.resourceUsage } : {}),
        };
      return prepared;
    },
  };
};
