import {
  OntahiDevtools,
  type OntahiDevtoolsProps,
  type OntahiDevtoolsConsoleOptions,
} from '@ontahi/devtools/react';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';

export const mountDevtools = ({
  transport,
  runtimeActivityTransport,
  entities,
  refresh,
}: {
  transport: NonNullable<OntahiDevtoolsProps['runtimeTransport']>;
  runtimeActivityTransport?: OntahiDevtoolsProps['runtimeActivityTransport'];
  entities: OntahiDevtoolsConsoleOptions['entities'];
  refresh: () => Promise<unknown>;
}) => {
  createRoot(document.querySelector('#devtools')!).render(
    createElement(OntahiDevtools, {
      openPreferenceKey: 'ontahi.gratitude-journal.devtools',
      runtimeTransport: transport,
      runtimeActivityTransport,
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
