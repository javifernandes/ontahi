export type OpenCodeModel = { providerID: string; modelID: string };

export type OpenCodeAgent = {
  name: string;
  prompt?: string;
  permission?: { permission: string; pattern: string; action: string }[];
};

export type OpenCodePart = {
  id: string;
  type: string;
  text?: string;
  synthetic?: boolean;
  ignored?: boolean;
  tool?: string;
  callID?: string;
  tokens?: { input?: number; output?: number; total?: number };
  state?: {
    status?: string;
    input?: { questions?: { question?: string }[] };
    metadata?: { answers?: string[][] };
  };
};

export type OpenCodeMessage = {
  info: {
    id: string;
    role: 'user' | 'assistant';
    parentID?: string;
    providerID?: string;
    modelID?: string;
    finish?: string;
    time?: { completed?: number };
    error?: unknown;
  };
  parts: OpenCodePart[];
};

export type OpenCodeQuestion = {
  id: string;
  sessionID: string;
  questions: { question: string; options: unknown[]; custom?: boolean }[];
  tool?: { callID?: string };
};

export type OpenCodeCatalog = {
  all: { id: string; models: Record<string, { limit?: { context?: number } }> }[];
};
