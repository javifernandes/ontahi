import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { entity, field, graphSchema } from '../../data-graph/index.js';

import {
  defineDomainOperation,
  defineDomainOperationsForEntity,
  failOperation,
  getCurrentInvocationContext,
  resolveResourceBinding,
  resourceBinding,
  runServerDomainOperationRaw,
  withInvocationContext,
  withServiceResourceAttempt,
} from './index.js';

describe('derived variant Operation publication', () => {
  it('rejects a late translation after an edit and publishes a retry from the new text', async () => {
    const Line = entity('TranslationProofLine', { id: field.id(), text: field.string() });
    let original = { revision: 'en-1', text: 'Good morning' };
    let published = { sourceRevision: 'en-1', text: 'Buenos días' };
    const previousPublication = published;

    let signalStarted!: () => void;
    const started = new Promise<void>(resolve => {
      signalStarted = resolve;
    });
    let finishFirstTranslation!: (text: string) => void;
    const firstTranslation = new Promise<string>(resolve => {
      finishFirstTranslation = resolve;
    });
    const translate = vi
      .fn<(text: string) => Promise<string>>()
      .mockImplementationOnce(() => {
        signalStarted();
        return firstTranslation;
      })
      .mockResolvedValueOnce('Buenas noches');

    const { translateToSpanish } = defineDomainOperationsForEntity(
      Line,
      {
        translateToSpanish: defineDomainOperation({
          input: graphSchema.object({ sourceRevision: field.string(), text: field.string() }),
          run: ({ sourceRevision, text }) =>
            Effect.promise(async () => ({
              sourceRevision,
              text: await translate(text),
            })),
        }),
      },
      { exposure: 'server-only', layer: 'tests.derived-variants' },
    );

    const refresh = async () => {
      const result = await runServerDomainOperationRaw(translateToSpanish, {
        sourceRevision: original.revision,
        text: original.text,
      });
      if (!result.success || !result.data) throw new Error('Translation Operation failed');

      // The in-memory fixture compares and publishes without an async gap.
      // A persistent adapter needs the equivalent guard in its publication transaction.
      if (result.data.sourceRevision !== original.revision) return 'stale';
      published = result.data;
      return 'published';
    };

    const pending = refresh();
    await started;
    original = { revision: 'en-2', text: 'Good night' };
    finishFirstTranslation('Buen día');

    await expect(pending).resolves.toBe('stale');
    expect(published).toBe(previousPublication);

    await expect(refresh()).resolves.toBe('published');
    expect(published).toEqual({ sourceRevision: 'en-2', text: 'Buenas noches' });
    expect(translate.mock.calls).toEqual([['Good morning'], ['Good night']]);
  });
});

describe('derived variant Resource admission', () => {
  it('routes platform and BYOK connections and admits only one competing attempt per remaining unit', async () => {
    const Line = entity('MeteredTranslationLine', { id: field.id(), text: field.string() });
    let signalStarted!: () => void;
    const started = new Promise<void>(resolve => {
      signalStarted = resolve;
    });
    let finishTranslation!: (text: string) => void;
    const pendingTranslation = new Promise<string>(resolve => {
      finishTranslation = resolve;
    });
    const platform = vi.fn(async (_text: string) => 'Hola desde plataforma');
    const byok = vi
      .fn<(text: string) => Promise<string>>()
      .mockResolvedValueOnce('Hola desde BYOK')
      .mockImplementationOnce(() => {
        signalStarted();
        return pendingTranslation;
      });
    const connections = { platform, customer: byok };
    type Workspace = keyof typeof connections;
    const translator = resourceBinding<(text: string) => Promise<string>>('translation');
    const resourceBindings = {
      [translator.id]: ({ scope }: { scope?: unknown }) =>
        scope === 'platform' || scope === 'customer' ? connections[scope] : undefined,
    };
    const remaining = new Map<Workspace, number>([
      ['platform', 2],
      ['customer', 2],
    ]);

    const { translateToSpanish } = defineDomainOperationsForEntity(
      Line,
      {
        translateToSpanish: defineDomainOperation({
          input: graphSchema.object({ sourceRevision: field.string(), text: field.string() }),
          run: ({ sourceRevision, text }) =>
            Effect.gen(function* () {
              const workspace = getCurrentInvocationContext()?.resourceBindingScope;
              if (workspace !== 'platform' && workspace !== 'customer') {
                return yield* failOperation('workspace_required', 'A Workspace is required.');
              }
              const translate = yield* Effect.promise(() => resolveResourceBinding(translator));

              // A synchronous reservation is atomic within this in-memory fixture.
              const available = remaining.get(workspace) ?? 0;
              if (available === 0) {
                return yield* failOperation(
                  'translation_quota_exhausted',
                  'Translation quota exhausted.',
                );
              }
              remaining.set(workspace, available - 1);

              return yield* Effect.promise(async () => ({
                sourceRevision,
                text: await withServiceResourceAttempt(
                  { resourceId: translator.id, action: 'translate' },
                  () => translate(text),
                ),
              }));
            }),
        }),
      },
      { exposure: 'server-only', layer: 'tests.derived-variants' },
    );
    const published = new Map<Workspace, { sourceRevision: string; text: string }>();
    const refresh = async (workspace: Workspace, sourceRevision: string, text: string) => {
      const result = await withInvocationContext(
        { principal: null, resourceBindingScope: workspace, resourceBindings },
        () => runServerDomainOperationRaw(translateToSpanish, { sourceRevision, text }),
      );
      if (result.success && result.data) published.set(workspace, result.data);
      return result;
    };

    await expect(refresh('platform', 'en-1', 'Hello')).resolves.toMatchObject({
      success: true,
      data: { text: 'Hola desde plataforma' },
    });
    await expect(refresh('customer', 'en-1', 'Hello')).resolves.toMatchObject({
      success: true,
      data: { text: 'Hola desde BYOK' },
    });

    const lastAdmitted = refresh('customer', 'en-2', 'Good night');
    await Promise.race([started, lastAdmitted]);
    try {
      await expect(refresh('customer', 'en-2', 'Good night')).resolves.toMatchObject({
        success: false,
        reason: 'translation_quota_exhausted',
      });
      expect(byok.mock.calls).toEqual([['Hello'], ['Good night']]);
      expect(platform.mock.calls).toEqual([['Hello']]);
      expect(remaining.get('customer')).toBe(0);
      expect(remaining.get('platform')).toBe(1);
      expect(published.get('customer')).toEqual({
        sourceRevision: 'en-1',
        text: 'Hola desde BYOK',
      });
    } finally {
      finishTranslation('Buenas noches');
    }

    await expect(lastAdmitted).resolves.toMatchObject({ success: true });
    expect(published.get('customer')).toEqual({ sourceRevision: 'en-2', text: 'Buenas noches' });
  });
});
