import { entity, field } from '../../../data-graph/index.js';

const ConversationBase = entity('AssistantConversation', {
  id: field.id(),
  activeRunId: field.nullable(field.string()),
});

const Message = entity('AssistantMessage', {
  id: field.id(),
  conversation: field.ref(ConversationBase),
  position: field.number(),
  role: field.enum(['user', 'assistant']),
  text: field.string(),
  runId: field.nullable(field.string()),
});

const Conversation = ConversationBase.hasMany('messages', Message, {
  via: 'conversation',
  ordered: true,
});

export const assistantEntities = { Conversation, Message } as const;
