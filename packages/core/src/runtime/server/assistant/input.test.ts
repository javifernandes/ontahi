import { describe, expect, it } from 'vitest';

import { graphSchema } from '../../../data-graph/index.js';

import { assistant } from './index.js';

const question = assistant.input({
  name: 'ask_student',
  description: 'Ask for the class name.',
  arguments: graphSchema.object({ question: graphSchema.nonEmptyString() }),
  prompt: ({ question }) => question,
  validateReply: reply => reply.length <= 8,
});

describe('assistant.input', () => {
  it('projects app-owned tool metadata and maps tool and native requests to the same input', () => {
    const prompt = 'What is the name?';
    expect(question.tool).toMatchObject({
      name: 'ask_student',
      description: 'Ask for the class name.',
      inputSchema: {
        type: 'object',
        required: ['question'],
        properties: { question: { type: 'string' } },
      },
    });
    const input = question.toInteraction({ kind: 'native', id: 'ask', prompt });
    expect(input).toEqual({ id: 'ask', prompt, input: { type: 'string' } });
    expect(
      question.toInteraction({
        kind: 'tool',
        id: 'ask',
        name: 'ask_student',
        arguments: { question: prompt },
      }),
    ).toEqual(input);
  });

  it('rejects other tools, malformed arguments, empty prompts and empty correlation IDs', () => {
    expect(() =>
      question.toInteraction({
        kind: 'tool',
        id: 'ask',
        name: 'another_tool',
        arguments: { question: 'Name?' },
      }),
    ).toThrow();
    expect(() =>
      question.toInteraction({
        kind: 'tool',
        id: 'ask',
        name: 'ask_student',
        arguments: { question: 2 },
      }),
    ).toThrow();
    expect(() => question.toInteraction({ kind: 'native', id: 'ask', prompt: ' ' })).toThrow();
    expect(() => question.toInteraction({ kind: 'native', id: ' ', prompt: 'Name?' })).toThrow();
    expect(question.acceptsReply('')).toBe(false);
    expect(question.acceptsReply('abcdefghij')).toBe(false);
    expect(question.acceptsReply('Pepita')).toBe(true);
  });
});
