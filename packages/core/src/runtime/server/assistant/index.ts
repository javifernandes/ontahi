import { defineAssistantInput } from './input.js';
import { defineAssistantTurn } from './turn.js';

export type {
  AssistantInputDefinition,
  AssistantInputRequest,
  AssistantInputTool,
} from './input.js';
export type { AssistantReply, AssistantTurnOutcome } from './turn.js';

export const assistant = { input: defineAssistantInput, turn: defineAssistantTurn };
