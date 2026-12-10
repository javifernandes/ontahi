import {
  Annotation,
  END,
  START,
  StateGraph,
  interrupt,
  type BaseCheckpointSaver,
} from '@langchain/langgraph';
import type { ModelResourceUsage } from '@ontahi/core/runtime/contracts';
import {
  markRuntimeFailure,
  markRuntimeSuccess,
  withRuntimeSpan,
  type AssistantChatModel,
  type AssistantInputDefinition,
  type ModelAssistantMessage,
  type ModelChatMessage,
  type ModelToolDefinition,
} from '@ontahi/core/runtime/server';
import { z } from 'zod';

export type LangGraphAssistantTool = Omit<ModelToolDefinition, 'inputSchema'> & {
  inputSchema: Exclude<Parameters<typeof z.fromJSONSchema>[0], boolean>;
  run(input: Record<string, unknown>, context: { callId: string; signal: AbortSignal }): unknown;
};

export type LangGraphAssistantEngineOptions = {
  model: AssistantChatModel;
  instructions: string;
  tools: readonly LangGraphAssistantTool[];
  checkpointer: BaseCheckpointSaver;
  contextLimitTokens?: number;
  question?: AssistantInputDefinition | false;
};

type QuestionReply = { id: string; prompt: string; answer: string };

const state = Annotation.Root({
  turnId: Annotation<string>(),
  text: Annotation<string>(),
  history: Annotation<ModelChatMessage[]>(),
  interactions: Annotation<QuestionReply[]>(),
  summary: Annotation<string | null>(),
  usage: Annotation<ModelResourceUsage[]>(),
  steps: Annotation<number>(),
});

function calls(history: ModelChatMessage[]) {
  const message = history.at(-1);
  return message?.role === 'assistant' ? message.calls : [];
}

export function createAssistantGraph(
  { model, instructions, tools, checkpointer, question }: LangGraphAssistantEngineOptions,
  emit: (turnId: string, text: string) => void,
) {
  const definitions: ModelToolDefinition[] = tools.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  }));
  if (question) definitions.push(question.tool);
  if (new Set(definitions.map(tool => tool.name)).size !== definitions.length)
    throw new Error('Assistant tool names must be unique.');

  const byName = new Map(
    tools.map(tool => [tool.name, { tool, schema: z.fromJSONSchema(tool.inputSchema) }]),
  );
  return new StateGraph(state)
    .addNode('startTurn', ({ text, history = [] }) => ({
      history: [...history, { role: 'user' as const, text }],
      interactions: [],
      summary: null,
      usage: [],
      steps: 0,
    }))
    .addNode('model', async ({ history, turnId, usage, steps }, config) => {
      if (steps >= 14) throw new Error('Assistant turn exceeded its model step limit.');
      const result = await withRuntimeSpan('ontahi.runtime.model.chat', {}, async span => {
        try {
          const response = await model.streamChat({
            instructions,
            messages: history,
            tools: definitions,
            signal: config.signal ?? new AbortController().signal,
            onText: text => emit(turnId, text),
          });
          markRuntimeSuccess(span);
          return response;
        } catch (error) {
          markRuntimeFailure(span, 'model_chat_failed');
          throw error;
        }
      });
      const message: ModelAssistantMessage = result.message;
      return {
        history: [...history, message],
        steps: steps + 1,
        usage: result.usage ? [...usage, result.usage] : usage,
        summary: message.calls.length ? null : message.text,
      };
    })
    .addNode('question', ({ history, interactions }) => {
      if (!question) throw new Error('Assistant questions are disabled.');
      const replies = calls(history)
        .filter(call => call.name === question.tool.name)
        .map(call => {
          const { prompt } = question.toInteraction({
            kind: 'tool',
            id: call.id,
            name: call.name,
            arguments: JSON.parse(call.arguments),
          });
          const answer: unknown = interrupt({ id: call.id, prompt });
          if (typeof answer !== 'string' || !answer.trim())
            throw new Error('Expected a text answer.');
          return { id: call.id, prompt, answer };
        });
      return { interactions: [...interactions, ...replies] };
    })
    .addNode('tools', async ({ history, interactions }, config) => {
      const outputs: ModelChatMessage[] = [];
      for (const call of calls(history)) {
        let text: string;
        try {
          const reply = interactions.find(reply => reply.id === call.id);
          const definition = byName.get(call.name);
          if (reply && question && call.name === question.tool.name) {
            text = JSON.stringify({ answer: reply.answer });
          } else {
            if (!definition) throw new Error('Unknown assistant tool: ' + call.name);
            const input: unknown = definition.schema.parse(JSON.parse(call.arguments));
            if (typeof input !== 'object' || input === null || Array.isArray(input))
              throw new Error('Assistant tool arguments must be an object.');
            text = JSON.stringify(
              (await definition.tool.run(input as Record<string, unknown>, {
                callId: call.id,
                signal: config.signal ?? new AbortController().signal,
              })) ?? null,
            );
          }
        } catch (error) {
          text = JSON.stringify({ error: error instanceof Error ? error.message : String(error) });
        }
        outputs.push({ role: 'tool', callId: call.id, text });
      }
      return { history: [...history, ...outputs] };
    })
    .addEdge(START, 'startTurn')
    .addEdge('startTurn', 'model')
    .addConditionalEdges('model', ({ history }) => {
      const pending = calls(history);
      if (question && pending.some(call => call.name === question.tool.name)) return 'question';
      return pending.length ? 'tools' : END;
    })
    .addEdge('question', 'tools')
    .addEdge('tools', 'model')
    .compile({ checkpointer });
}
