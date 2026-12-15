import { createRemoteDataGraphRuntime } from '@ontahi/core';
import { createRuntimeProtocolExchange } from '@ontahi/core/runtime/protocol';
import { createDiagnosticRuntimeTransportRouter } from '@ontahi/devtools';
import { createBrowserOperationClient, runBrowserEffect } from '@ontahi/runtime-browser';

import { Gratitude, gratitudeInputs, gratitudesOn } from '../entities/gratitude.js';
import { journalSummariesOn } from '../entities/summary.js';
import { Tag, tagInputs, gratitudesTagged, tagsWithGratitudes } from '../entities/tag.js';

import { redactJournalPayload } from './activity.js';
import { connectJournalRuntime } from './connect.js';

export const createLocalJournalRuntime = async () => {
  const connection = await connectJournalRuntime(new URLSearchParams(location.search));
  const transport = createDiagnosticRuntimeTransportRouter({
    transports: { browser: connection.transport },
    diagnostics: {
      capturePayloads: true,
      redact: redactJournalPayload,
      requestExecutionPlacement: connection.requestExecutionPlacement,
    },
  });
  const exchange = createRuntimeProtocolExchange({ transport });
  const graph = createRemoteDataGraphRuntime({
    transport: body => exchange({ family: 'graph.read', body }),
  });
  return {
    ...connection,
    transport,
    execute: createBrowserOperationClient(transport),
    read: (date: string, tagId?: string) =>
      runBrowserEffect(
        graph.run(tagId ? gratitudesTagged(date, tagId) : gratitudesOn(date), undefined),
      ),
    summaries: (date: string) => runBrowserEffect(graph.run(journalSummariesOn(date), undefined)),
    tags: () => runBrowserEffect(graph.run(tagsWithGratitudes(), undefined)),
    consoleEntities: [
      { definition: Gratitude, inputs: gratitudeInputs },
      { definition: Tag, inputs: tagInputs },
    ].map(({ definition, inputs }) => ({
      definition,
      domain: Object.fromEntries(
        Object.entries(inputs).map(([name, input]) => [
          name,
          { name, id: `${definition.name}.${name}`, entityName: definition.name, input },
        ]),
      ),
    })),
  };
};
