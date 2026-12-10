import { mkdir, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type {
  AgentSession,
  ModelRuntime as PiModelRuntime,
  SessionManager as PiSessionManager,
} from '@earendil-works/pi-coding-agent';
import {
  assistant,
  type AssistantInputDefinition,
  type AssistantTextPart,
  type AssistantTurnEngine,
  type AssistantTurnUpdate,
} from '@ontahi/core/runtime/server';

import {
  assistantTextId,
  piSnapshot,
  questionResult,
  savedQuestionAnswer,
  turnEntries,
} from './snapshot.js';
import { tracePiModelRuntime } from './telemetry.js';

export type PiEngineOptions = {
  directory: string;
  stateDirectory: string;
  model: { provider: string; id: string };
  instructions: string;
  tools?: readonly ('read' | 'edit' | 'write' | 'grep' | 'find' | 'ls' | 'bash')[];
  question?: AssistantInputDefinition | false;
  modelRuntime?: PiModelRuntime;
};

type Snapshot = Awaited<ReturnType<AssistantTurnEngine['snapshot']>>;
type PiContextUsage = {
  provider: string;
  model: string;
  context: { usedTokens: number | null; limitTokens: number };
};

export type PiEngine = AssistantTurnEngine & {
  check(): Promise<void>;
  create(): Promise<{ id: string }>;
  readUsage(id?: string): Promise<PiContextUsage | null>;
};

type LiveSession = {
  manager: PiSessionManager;
  session: AgentSession;
  listeners: Set<(update: AssistantTurnUpdate) => void>;
  parts: Map<string, AssistantTextPart>;
  running: boolean;
  recovering: boolean;
  error: string;
  question?: NonNullable<Snapshot['question']>;
  answer?: (text: string) => void;
};

const notify = (session: Pick<LiveSession, 'listeners'>, update: AssistantTurnUpdate) => {
  for (const listener of session.listeners) listener(update);
};

export async function createPiEngine(options: PiEngineOptions): Promise<PiEngine> {
  const {
    createAgentSession,
    DefaultResourceLoader,
    ModelRuntime,
    SessionManager,
    SettingsManager,
  } = await import('@earendil-works/pi-coding-agent');
  const cwd = await realpath(options.directory);
  const state = resolve(options.stateDirectory);
  await mkdir(state, { recursive: true, mode: 0o700 });
  const runtime =
    options.modelRuntime ??
    (await ModelRuntime.create({
      authPath: join(state, 'auth.json'),
      modelsPath: join(state, 'models.json'),
      modelsStorePath: join(state, 'models-store.json'),
    }));
  const tracedRuntime = tracePiModelRuntime(runtime);
  const model = runtime.getModel(options.model.provider, options.model.id);
  if (!model) throw new Error('Pi does not recognize the configured model.');
  const question = options.question ?? assistant.question();
  const sessions = new Map<string, Promise<LiveSession>>();
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir: state,
    settingsManager,
    systemPrompt: options.instructions,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();

  async function attach(
    current: Omit<LiveSession, 'session'> & { session?: AgentSession },
  ): Promise<LiveSession> {
    const { session } = await createAgentSession({
      cwd,
      agentDir: state,
      modelRuntime: tracedRuntime,
      model,
      thinkingLevel: 'off',
      sessionManager: current.manager,
      settingsManager,
      resourceLoader,
      tools: [
        ...(options.tools ?? ['read', 'edit', 'write', 'grep', 'find', 'ls']),
        ...(question ? [question.tool.name] : []),
      ],
      customTools: question
        ? [
            {
              name: question.tool.name,
              label: 'Open question',
              description: question.tool.description,
              parameters: question.tool.inputSchema,
              executionMode: 'sequential',
              async execute(id, arguments_, signal) {
                const { prompt } = question.toInteraction({
                  kind: 'tool',
                  id,
                  name: question.tool.name,
                  arguments: arguments_,
                });
                const value = await new Promise<string>((resolveAnswer, reject) => {
                  if (signal?.aborted) {
                    reject(signal.reason);
                    return;
                  }
                  const abort = () => reject(signal?.reason);
                  signal?.addEventListener('abort', abort, { once: true });
                  current.answer = text => {
                    signal?.removeEventListener('abort', abort);
                    resolveAnswer(text);
                  };
                  current.question = { id, callId: id, text: prompt };
                  notify(current, 'snapshot');
                }).finally(() => {
                  current.answer = undefined;
                  current.question = undefined;
                });
                return { content: [{ type: 'text', text: value }], details: {} };
              },
            },
          ]
        : [],
    });
    const live = Object.assign(current, { session });
    session.subscribe(event => {
      if (event.type !== 'message_update' || event.assistantMessageEvent.type !== 'text_delta')
        return;
      const turn = turnEntries(current.manager.getBranch());
      const turnId = turn[0]?.id;
      if (!turnId) return;
      const completed = turn.filter(entry => entry.message.role === 'assistant').length;
      const id = assistantTextId(turnId, completed);
      const text = (current.parts.get(id)?.text ?? '') + event.assistantMessageEvent.delta;
      current.parts.set(id, { text, streamed: true });
      notify(live, 'text');
    });
    return live;
  }

  const newState = (manager: PiSessionManager) => ({
    manager,
    listeners: new Set<(update: AssistantTurnUpdate) => void>(),
    parts: new Map<string, AssistantTextPart>(),
    running: false,
    recovering: false,
    error: '',
  });

  function open(id: string) {
    const existing = sessions.get(id);
    if (existing) return existing;
    const loading = (async () => {
      const name = (await readdir(state)).find(file => file.endsWith('_' + id + '.jsonl'));
      if (!name) throw new Error('Pi session history was not found.');
      const manager = SessionManager.open(join(state, name), state, cwd);
      if (manager.getSessionId() !== id)
        throw new Error('Pi session ID does not match its history.');
      return attach(newState(manager));
    })().catch(error => {
      sessions.delete(id);
      throw error;
    });
    sessions.set(id, loading);
    return loading;
  }

  const snapshot = (current: LiveSession) =>
    piSnapshot(
      current.manager.getBranch(),
      question,
      current.running || current.recovering,
      current.question,
      current.error,
    );

  function launch(current: LiveSession, action: () => Promise<void>) {
    current.running = true;
    current.error = '';
    current.parts.clear();
    void action()
      .catch((error: unknown) => {
        current.error = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        current.running = false;
        current.parts.clear();
        notify(current, 'snapshot');
      });
  }

  return {
    async check() {},
    async create() {
      const manager = SessionManager.create(cwd, state);
      const id = manager.getSessionId();
      await attach(newState(manager)).then(current => sessions.set(id, Promise.resolve(current)));
      return { id };
    },
    async observeTurn(id, signal, listener) {
      const current = await open(id);
      if (!signal.aborted) {
        current.listeners.add(listener);
        signal.addEventListener('abort', () => current.listeners.delete(listener), { once: true });
      }
      return current.parts;
    },
    async snapshot(id) {
      return snapshot(await open(id));
    },
    async send(id, text) {
      const current = await open(id);
      if (current.running || current.recovering || snapshot(current).pendingQuestionId)
        throw new Error('A Pi turn is already active.');
      launch(current, () => current.session.prompt(text));
    },
    async answer(id, questionId, text) {
      const current = await open(id);
      if (
        !question ||
        current.recovering ||
        snapshot(current).pendingQuestionId !== questionId ||
        !text.trim()
      )
        throw new Error('The Pi question is no longer pending or the answer is invalid.');
      if (current.answer) {
        const answer = current.answer;
        current.answer = undefined;
        current.question = undefined;
        answer(text);
        return;
      }
      current.recovering = true;
      try {
        const saved = savedQuestionAnswer(current.manager.getBranch(), question);
        if (saved && saved.text !== text) throw new Error('The saved Pi answer does not match.');
        if (!saved) {
          current.manager.appendMessage(questionResult(question.tool.name, questionId, text));
        }
        await current.session.dispose();
        await attach(current);
        launch(current, () => current.session.agent.continue());
      } finally {
        current.recovering = false;
      }
    },
    async readUsage(id) {
      if (!id) return null;
      const { session } = await open(id);
      const context = session.getContextUsage();
      const selected = session.model;
      if (!context || !selected) return null;
      return {
        provider: selected.provider,
        model: selected.id,
        context: { usedTokens: context.tokens, limitTokens: context.contextWindow },
      };
    },
  };
}
