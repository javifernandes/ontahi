import { graphSchema } from '../../../data-graph/definitions.js';
import { toGraphJsonSchema, type GraphJsonSchema } from '../../../data-graph/schema-descriptor.js';
import { parseGraphSchema, type GraphSchemaValue } from '../../../data-graph/schema.js';
import type { AnyGraphObjectDefinition } from '../../../model/schema/definition.js';
import type { TaskInputInteractionRequest } from '../tasks/types.js';

export type AssistantInputTool = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: GraphJsonSchema;
};

export type AssistantInputRequest = {
  readonly id: string;
  readonly replyTo?: string;
} & (
  | { readonly kind: 'native'; readonly prompt: string }
  | { readonly kind: 'tool'; readonly name: string; readonly arguments: unknown }
);

export type AssistantInputBinding = {
  readonly tool?: AssistantInputTool;
  readonly toInteraction: (
    request: AssistantInputRequest,
  ) => TaskInputInteractionRequest<{ type: 'string' }>;
  readonly acceptsReply: (value: string) => boolean;
};

export type AssistantInputDefinition = AssistantInputBinding & {
  readonly tool: AssistantInputTool;
};

type AssistantReplyOptions = { validateReply?: (value: string) => boolean };

type AssistantInputOptions<TSchema extends AnyGraphObjectDefinition> = AssistantReplyOptions & {
  name: string;
  description: string;
  arguments: TSchema;
  prompt: (args: GraphSchemaValue<TSchema>) => string;
};

const bindInput = (
  resolvePrompt: (request: AssistantInputRequest) => string,
  { validateReply }: AssistantReplyOptions,
): AssistantInputBinding => ({
  toInteraction: request => {
    if (!request.id.trim() || (request.replyTo !== undefined && !request.replyTo.trim())) {
      throw new TypeError('An Assistant input request requires a stable correlation ID.');
    }
    const prompt = resolvePrompt(request);
    if (!prompt.trim()) throw new TypeError('An Assistant input request requires a prompt.');
    return { id: request.id, prompt, input: { type: 'string' } };
  },
  acceptsReply: value => Boolean(value.trim()) && (validateReply?.(value) ?? true),
});

export const defineAssistantNativeInput = (
  options: AssistantReplyOptions = {},
): AssistantInputBinding =>
  bindInput(request => {
    if (request.kind !== 'native') {
      throw new TypeError('A native Assistant input accepts only engine-owned prompts.');
    }
    return request.prompt;
  }, options);

export const defineAssistantInput = <TSchema extends AnyGraphObjectDefinition>(
  options: AssistantInputOptions<TSchema>,
): AssistantInputDefinition => {
  const { name, description, arguments: schema, prompt } = options;
  if (!name.trim() || !description.trim()) {
    throw new TypeError('An Assistant input tool requires a name and description.');
  }

  return {
    tool: { name, description, inputSchema: toGraphJsonSchema(schema) },
    ...bindInput(request => {
      if (request.kind === 'native') return request.prompt;
      if (request.name !== name) {
        throw new TypeError('The input request does not match the declared Assistant tool.');
      }
      return prompt(parseGraphSchema(schema, request.arguments));
    }, options),
  };
};

/** Standard tool projection for engines without a native open-text question. */
export const defineAssistantQuestion = (
  options: AssistantReplyOptions = {},
): AssistantInputDefinition =>
  defineAssistantInput({
    ...options,
    name: 'ask_question',
    description: 'Ask the participant an open question when information is needed to continue.',
    arguments: graphSchema.object({ question: graphSchema.nonEmptyString() }),
    prompt: ({ question }) => question,
  });
