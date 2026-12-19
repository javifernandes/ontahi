import { Effect } from 'effect';

import {
  TRANSACTIONAL_EVENT_ACCEPTANCE,
  type TransactionalEventAcceptance,
} from '../../transaction.js';
import {
  deferDataGraphPostCommitWork,
  getCurrentDataGraphRuntime,
  hasDataGraphTransactionScope,
} from '../data-graph.js';
import { createOperationFailure, failOperation } from '../failures.js';

import type { EventEmission } from './types.js';

type ScopedRuntime = { [TRANSACTIONAL_EVENT_ACCEPTANCE]?: TransactionalEventAcceptance };

/** Accept a declared Event in the active Graph transaction. */
export const publishEventAtomically = (emission: EventEmission) =>
  Effect.gen(function* () {
    const acceptance =
      getCurrentDataGraphRuntime<ScopedRuntime>()?.[TRANSACTIONAL_EVENT_ACCEPTANCE];
    if (!hasDataGraphTransactionScope() || !acceptance) {
      return yield* failOperation(
        'execution_unavailable',
        'Atomic Event publication requires a Graph transaction bound to the application Event storage.',
      );
    }

    const notify = acceptance.notifyCommitted;
    return yield* Effect.tryPromise({
      try: () => acceptance.accept(emission),
      catch: cause =>
        createOperationFailure(
          'event_publication_failed',
          cause instanceof Error ? cause.message : 'Atomic Event publication failed.',
        ),
    }).pipe(
      Effect.tap(occurrence =>
        Effect.sync(() => {
          if (notify) deferDataGraphPostCommitWork(() => notify(occurrence));
        }),
      ),
      Effect.uninterruptible,
    );
  });
