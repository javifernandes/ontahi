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

export type AssistantInputDefinition = {
  readonly tool: AssistantInputTool;
  readonly toInteraction: (
    request: AssistantInputRequest,
  ) => TaskInputInteractionRequest<{ type: 'string' }>;
  readonly acceptsReply: (value: string) => boolean;
};

type AssistantInputOptions<TSchema extends AnyGraphObjectDefinition> = {
  name: string;
  description: string;
  arguments: TSchema;
  prompt: (args: GraphSchemaValue<TSchema>) => string;
  validateReply?: (value: string) => boolean;
};

export const defineAssistantInput = <TSchema extends AnyGraphObjectDefinition>(
  options: AssistantInputOptions<TSchema>,
): AssistantInputDefinition => {
  const { name, description, arguments: schema, prompt, validateReply } = options;
  if (!name.trim() || !description.trim()) {
    throw new TypeError('An Assistant input tool requires a name and description.');
  }

  return {
    tool: { name, description, inputSchema: toGraphJsonSchema(schema) },
    toInteraction: request => {
      if (!request.id.trim() || (request.replyTo !== undefined && !request.replyTo.trim())) {
        throw new TypeError('An Assistant input request requires a stable correlation ID.');
      }
      if (request.kind === 'tool' && request.name !== name) {
        throw new TypeError('The input request does not match the declared Assistant tool.');
      }
      const text =
        request.kind === 'native'
          ? request.prompt
          : prompt(parseGraphSchema(schema, request.arguments));
      if (!text.trim()) throw new TypeError('An Assistant input request requires a prompt.');
      return { id: request.id, prompt: text, input: { type: 'string' } };
    },
    acceptsReply: value => Boolean(value.trim()) && (validateReply?.(value) ?? true),
  };
};
