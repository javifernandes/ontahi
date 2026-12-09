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
export type { AssistantReply, AssistantTurnOutcome } from './turn.js';

export const assistant = {
  input: defineAssistantInput,
  nativeInput: defineAssistantNativeInput,
  question: defineAssistantQuestion,
  turn: defineAssistantTurn,
};
