import type { ModelResourceUsage } from '../../contracts.js';

export type ModelToolDefinition = {
  name: string;
  description: string;
  inputSchema: object;
};

export type ModelToolCall = {
  id: string;
  name: string;
  arguments: string;
};

export type ModelAssistantMessage = {
  role: 'assistant';
  text: string;
  calls: readonly ModelToolCall[];
};

export type ModelChatMessage =
  | { role: 'user'; text: string }
  | ModelAssistantMessage
  | { role: 'tool'; callId: string; text: string };

export type AssistantChatModel = {
  streamChat(input: {
    instructions: string;
    messages: readonly ModelChatMessage[];
    tools: readonly ModelToolDefinition[];
    signal: AbortSignal;
    onText: (delta: string) => void;
  }): Promise<{ message: ModelAssistantMessage; usage?: ModelResourceUsage }>;
};
