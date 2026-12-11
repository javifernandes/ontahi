import { Effect, Exit, Fiber, Runtime } from 'effect';

import type { SelectionAst } from '../../data-graph/selection-ast.js';
import type { CommittedMutationSet } from '../mutation/impact.js';
import { toGraphCommandRequest, type GraphCommandRequest } from '../protocol/command/protocol.js';
import type { AppliedMutationOutcome } from '../reaction/mutation.js';
import {
  appendMutation,
  mutationJournalFor,
  resolveUnitOfWork,
  sealUnitOfWorkMutationJournal,
  commitMutationSetToUnitOfWork,
  type MutationJournalBudget,
  type UnitOfWork,
} from '../unit-of-work.js';

import { getConfiguredRuntimeTelemetry, getServerRuntimeConfig } from './config.js';
import type { OperationRuntimeContext } from './context-types.js';
import {
  getOperationRuntimeContext,
  getRequiredOperationRuntimeContext,
  operationRuntimeContextStorage,
} from './context.js';

export {
  sealUnitOfWorkMutationJournal,
  commitMutationSetToUnitOfWork,
  type UnitOfWork,
  type UnitOfWorkMutationJournalApi,
  type UnitOfWorkRefResolutionApi,
  type UnitOfWorkRefResolutionOptions,
} from '../unit-of-work.js';

export const COMMITTED_MUTATION_DELIVERY_RESOURCE_KEY = 'unitOfWork.committedMutationDelivery';

export type CommittedMutationCommit = {
  readonly id: string;
  readonly mutations: CommittedMutationSet;
};

export type CommittedMutationDelivery = (commit: CommittedMutationCommit) => void;

let mutationCommitSequence = 0;

export const createCommittedMutationCommit = (
  mutations: CommittedMutationSet,
): CommittedMutationCommit => ({
  id:
    globalThis.crypto?.randomUUID?.() ??
    `ontahi-mutation-${Date.now()}-${(mutationCommitSequence += 1)}`,
  mutations,
});

export const deliverCommittedMutationsToCurrentRuntime = (
  commit: CommittedMutationCommit,
): void => {
  if (commit.mutations.mutations.length === 0) return;
  const delivery = getOperationRuntimeContext()?.resources.get(
    COMMITTED_MUTATION_DELIVERY_RESOURCE_KEY,
  ) as CommittedMutationDelivery | undefined;
  delivery?.(commit);
};

export type ChildUnitOfWorkOptions = {
  isolatedResources?: Iterable<string>;
  resources?: Iterable<readonly [string, unknown]>;
};

const resolveMutationJournalBudget = (): MutationJournalBudget => {
  const configured = getServerRuntimeConfig().mutationJournal;
  const maxEntries = configured.maxEntries ?? 64;
  const maxBytes = configured.maxBytes ?? 64 * 1024;
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new TypeError('Mutation journal maxEntries must be a positive integer.');
  }
  if (!Number.isInteger(maxBytes) || maxBytes < 128) {
    throw new TypeError('Mutation journal maxBytes must be an integer of at least 128.');
  }
  return { maxEntries, maxBytes };
};

export const getCurrentUnitOfWork = (): UnitOfWork | undefined => {
  const context = getOperationRuntimeContext();
  return context ? resolveUnitOfWork(context.resources, resolveMutationJournalBudget) : undefined;
};

export const getRequiredUnitOfWork = (): UnitOfWork => {
  const current = getCurrentUnitOfWork();
  if (!current) throw new Error('UnitOfWork is not available outside a server operation context');
  return current;
};

export const recordAppliedGraphCommand = (command: AppliedMutationOutcome['command']): boolean => {
  const unitOfWork = getCurrentUnitOfWork();
  if (!unitOfWork) return false;
  const journal = mutationJournalFor(unitOfWork);
  appendMutation(journal, {
    effect: { kind: 'graph-command', request: toGraphCommandRequest(command) },
    provenance: 'captured',
  });
  return true;
};

export const recordAppliedMutationOutcome = (outcome: AppliedMutationOutcome): boolean =>
  recordAppliedGraphCommand(outcome.command);

export const declareGraphMutation = (command: GraphCommandRequest['command']): void => {
  getRequiredUnitOfWork().mutations.declare(command);
};

export const declareSelectionChange = (selection: SelectionAst): void => {
  getRequiredUnitOfWork().mutations.changed(selection);
};

export const sealCurrentUnitOfWorkMutationJournal = (): CommittedMutationSet =>
  sealUnitOfWorkMutationJournal(getRequiredUnitOfWork());

export const commitMutationSetToCurrentUnitOfWork = (set: CommittedMutationSet): void =>
  commitMutationSetToUnitOfWork(getRequiredUnitOfWork(), set);

const resumeOutsideChildContext = <TValue>(
  parent: OperationRuntimeContext | undefined,
  resume: () => TValue,
): TValue =>
  parent
    ? operationRuntimeContextStorage.run(parent, resume)
    : operationRuntimeContextStorage.exit(resume);

const runInOperationContext = <TValue, TError, TRequirements>(
  context: OperationRuntimeContext,
  effect: Effect.Effect<TValue, TError, TRequirements>,
): Effect.Effect<TValue, TError, TRequirements> =>
  Effect.runtime<TRequirements>().pipe(
    Effect.flatMap(runtime =>
      Effect.async<TValue, TError>((resume, signal) => {
        const parent = getOperationRuntimeContext();
        const fiber = operationRuntimeContextStorage.run(context, () =>
          Runtime.runFork(runtime)(effect, { immediate: true }),
        );

        fiber.addObserver(exit =>
          resumeOutsideChildContext(parent, () =>
            resume(
              Exit.match(exit, {
                onFailure: Effect.failCause,
                onSuccess: Effect.succeed,
              }),
            ),
          ),
        );

        if (signal.aborted) {
          Runtime.runFork(runtime)(Fiber.interrupt(fiber), { immediate: true });
        }

        return Effect.sync(() => {
          Runtime.runFork(runtime)(Fiber.interrupt(fiber), { immediate: true });
        });
      }),
    ),
  );

export const withChildUnitOfWork = <TValue, TError, TRequirements>(
  effect: Effect.Effect<TValue, TError, TRequirements>,
  options: ChildUnitOfWorkOptions = {},
): Effect.Effect<TValue, TError, TRequirements> =>
  Effect.suspend(() => {
    const parent = getRequiredOperationRuntimeContext();
    const resources = new Map(parent.resources);
    for (const key of options.isolatedResources ?? []) resources.delete(key);
    for (const [key, value] of options.resources ?? []) resources.set(key, value);

    const child = runInOperationContext({ ...parent, resources }, effect);
    const telemetry = getConfiguredRuntimeTelemetry();
    if (!telemetry) return child;

    return Effect.runtime<TRequirements>().pipe(
      Effect.flatMap(runtime =>
        Effect.promise(signal =>
          telemetry.withSpan('ontahi.runtime.unit_of_work', {}, async span => {
            const exit = await Runtime.runPromiseExit(runtime)(child, { signal });
            if (Exit.isSuccess(exit)) {
              telemetry.markSuccess(span);
            } else {
              telemetry.markFailure(span, 'unit_of_work_failed');
            }
            return exit;
          }),
        ),
      ),
      Effect.flatten,
    );
  });
