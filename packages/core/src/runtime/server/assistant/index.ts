import { assistantEntities } from './entities.js';
import { writeAssistantHistory } from './history.js';
import {
  defineAssistantInput,
  defineAssistantNativeInput,
  defineAssistantQuestion,
} from './input.js';
import { defineAssistantTurn } from './turn.js';

export type {
  AssistantInputBinding,
  AssistantInputDefinition,
  AssistantInputRequest,
  AssistantInputTool,
} from './input.js';
export type { AssistantConversation, AssistantConversationProgress } from './conversation.js';
export type { AssistantHistoryMessage } from './history.js';
export type { AssistantReply, AssistantTurnOutcome } from './turn.js';

export const assistant = {
  entities: assistantEntities,
  writeHistory: writeAssistantHistory,
  input: defineAssistantInput,
  nativeInput: defineAssistantNativeInput,
  question: defineAssistantQuestion,
  turn: defineAssistantTurn,
};
