import type { AssistantTurnEngine } from '@ontahi/core/runtime/server';
import { createOpenCodeEngine } from '@ontahi/opencode';

export const engine: AssistantTurnEngine = createOpenCodeEngine({
  origin: 'http://127.0.0.1:49172',
  directory: '/tmp/exercise',
  agentName: 'fixture',
  model: { providerID: 'fixture', modelID: 'model' },
});
