import { bindAssistantEngineTurn } from './engine-turn.js';
import { assistantEntities } from './entities.js';
import { writeAssistantHistory } from './history.js';
import {
  defineAssistantInput,
  defineAssistantNativeInput,
  defineAssistantQuestion,
} from './input.js';
import { observeAssistantHistory } from './observe-history.js';
import { defineAssistantTurn } from './turn.js';

export type {
  AssistantInputBinding,
  AssistantInputDefinition,
  AssistantInputRequest,
  AssistantInputTool,
} from './input.js';
export type { AssistantConversation, AssistantConversationProgress } from './conversation.js';
export type { AssistantTurnEngine, AssistantTextPart, AssistantTurnUpdate } from './engine-turn.js';
export type { AssistantHistoryMessage } from './history.js';
export type { AssistantReply, AssistantTurnOutcome } from './turn.js';

export const assistant = {
  entities: assistantEntities,
  writeHistory: writeAssistantHistory,
  observeHistory: observeAssistantHistory,
  engineTurn: bindAssistantEngineTurn,
  input: defineAssistantInput,
  nativeInput: defineAssistantNativeInput,
  question: defineAssistantQuestion,
  turn: defineAssistantTurn,
};
