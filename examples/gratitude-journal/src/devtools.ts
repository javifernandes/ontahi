import {
  OntahiDevtools,
  type OntahiDevtoolsProps,
  type OntahiDevtoolsConsoleOptions,
} from '@ontahi/devtools/react';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';

export const mountDevtools = ({
  transport,
  entities,
  refresh,
}: {
  transport: NonNullable<OntahiDevtoolsProps['runtimeTransport']>;
  entities: OntahiDevtoolsConsoleOptions['entities'];
  refresh: () => Promise<unknown>;
}) => {
  createRoot(document.querySelector('#devtools')!).render(
    createElement(OntahiDevtools, {
      runtimeTransport: transport,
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
