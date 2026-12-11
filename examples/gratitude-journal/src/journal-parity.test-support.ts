import { Effect } from 'effect';

import { createEntityRef } from '@ontahi/core';
import { createJournal, type InvokeJournalOperation } from './journal.js';
import type { UnitOfWork } from '@ontahi/core/runtime/operation-host';

type Run = <A>(effect: Effect.Effect<A, unknown>) => Promise<A>;

export const runJournalScenario = async (
  run: Run,
  current: Effect.Effect<UnitOfWork>,
  invoke: InvokeJournalOperation,
) => {
  const { write, append, inspect, ref, read, getLookups } = createJournal(
    '2026-12-11',
    current,
    invoke,
  );
  const reject = (effect: Effect.Effect<unknown, unknown>) =>
    run(Effect.flip(effect)) as Promise<{ reason: string }>;
  const blank = await reject(invoke('writeEntry', write, { text: ' ' }));
  const malformed = await reject(invoke('writeEntry', write, { text: 42 }));
  const missing = await reject(
    invoke('appendGratitude', append, {
      entry: createEntityRef('JournalEntry', { id: 'missing' }),
      text: 'A note',
    }),
  );
  await run(invoke('writeEntry', write, { text: 'Una llamada de una amiga' }));
  const beforeAppend = getLookups();
  const { mutations } = (await run(
    invoke('appendGratitude', append, {
      entry: ref,
      text: 'Un almuerzo sin apuro',
    }),
  )) as { mutations: number };
  const appendLookups = getLookups() - beforeAppend;
  await run(invoke('inspect', inspect, { entry: ref }));
  const entry = await run(read());
  const isolation = await Promise.all([run(current), run(current)]);
  return {
    entry,
    appendLookups,
    lookups: getLookups(),
    mutations,
    isolated: isolation[0] !== isolation[1],
    rejectedBlank: blank.reason === 'blank_gratitude',
    rejectedMalformed: malformed.reason === 'invalid_input',
    rejectedMissing: missing.reason === 'entity_not_found',
  };
};
