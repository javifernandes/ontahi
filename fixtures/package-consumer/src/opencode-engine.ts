import { fileURLToPath } from 'node:url';

import type { AssistantTurnEngine } from '@ontahi/core/runtime/server';
import { createOpenCodeEngine } from '@ontahi/opencode';

export const engine: AssistantTurnEngine = createOpenCodeEngine({
  origin: 'http://127.0.0.1:49172',
  directory: fileURLToPath(new URL('.', import.meta.url)),
  agentName: 'fixture',
  model: { providerID: 'fixture', modelID: 'model' },
});
