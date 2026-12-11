import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import {
  OntahiDevtools,
  type OntahiDevtoolsProps,
  type OntahiDevtoolsConsoleOptions,
} from '@ontahi/devtools/react';

export const mountDevtools = ({
  transport,
  diagnostics,
  entities,
  refresh,
}: {
  transport: NonNullable<OntahiDevtoolsProps['runtimeTransport']>;
  diagnostics: NonNullable<OntahiDevtoolsProps['diagnostics']>;
  entities: OntahiDevtoolsConsoleOptions['entities'];
  refresh: () => Promise<unknown>;
}) => {
  createRoot(document.querySelector('#devtools')!).render(
    createElement(OntahiDevtools, {
      runtimeTransport: transport,
      diagnostics,
      console: {
        entities,
        initialDocument: 'JournalEntry.many()',
        onActionExecuted: async () => {
          await refresh();
        },
      },
    }),
  );
};
