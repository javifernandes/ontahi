# @ontahi/opencode

OpenCode engine adapter for Ontahí Assistant. Connects to an existing loopback
OpenCode server and translates session snapshots, native open questions, streamed
text, and model usage to Assistant. Session IDs stay valid as long as the OpenCode
server retains its history.

```ts
import { createOpenCodeEngine } from '@ontahi/opencode';

const engine = createOpenCodeEngine({
  origin: 'http://127.0.0.1:49172',
  directory: exerciseDirectory,
  agentName: 'estudiante',
  model: { providerID: 'opencode', modelID: 'big-pickle' },
});
```

Pass the engine to `assistant.engineTurn` and `assistant.observeHistory`. The host
starts and configures OpenCode, chooses the agent and model, supplies authentication
when enabled, and owns workspace diffs and tests. The selected agent must allow
the native question tool. The adapter supports single open-text questions.
