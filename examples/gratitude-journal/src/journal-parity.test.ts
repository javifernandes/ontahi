import { Effect } from 'effect';
import { expect, it } from 'vitest';

import {
  browserUnitOfWork,
  withBrowserUnitOfWork,
  runBrowserDomainOperation,
  runBrowserEffect,
} from '@ontahi/runtime-browser';
import { runJournalScenario } from './journal-parity.test-support.js';
import {
  defineDomainOperationsForEntity,
  getRequiredUnitOfWork,
  runServerDomainOperationRaw,
  runServerEffect,
} from '@ontahi/core/runtime/server';

it('runs the same journal effects in the Node and portable browser scopes', async () => {
  const node = await runJournalScenario(
    effect => runServerEffect(effect, { scope: 'journal-parity' }),
    Effect.sync(getRequiredUnitOfWork),
    (name, operation, input) =>
      Effect.suspend(() => {
        const parsed = operation.input.safeParse(input);
        if (!parsed.success) return Effect.fail({ reason: 'invalid_input' });
        return Effect.promise(() =>
          runServerDomainOperationRaw(
            defineDomainOperationsForEntity(
              'JournalEntry',
              { [name]: operation },
              {
                exposure: 'server-only',
                layer: 'journal-parity',
              },
            )[name]!,
            parsed.data,
          ),
        ).pipe(
          Effect.flatMap(result =>
            result.success ? Effect.succeed(result.data) : Effect.fail(result),
          ),
        );
      }),
  );
  const browser = await runJournalScenario(
    effect => runBrowserEffect(withBrowserUnitOfWork(effect)),
    browserUnitOfWork,
    (_name, operation, input) =>
      runBrowserDomainOperation(operation, input, () => () => {
        throw new Error('Journal refs declare their resolver');
      }),
  );
  expect(browser).toEqual(node);
  expect(browser).toEqual({
    entry: {
      id: '2026-12-11',
      date: '2026-12-11',
      gratitudes: ['Una llamada de una amiga', 'Un almuerzo sin apuro'],
    },
    appendLookups: 1,
    lookups: 3,
    mutations: 1,
    isolated: true,
    rejectedBlank: true,
    rejectedMalformed: true,
    rejectedMissing: true,
  });
});
