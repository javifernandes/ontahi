import { describe, expect, it } from 'vitest';

import {
  createReplicatedVersionedMaterializerRunner,
  type Materializer,
  type MaterializerDependency,
} from './materializer.js';

type PublishedVariant = {
  revision: string;
  derivedFrom: string;
};

type VariantInput = {
  revisions: Record<string, string>;
  publications: Record<string, PublishedVariant>;
};
type Freshness = Record<string, 'missing' | 'current' | 'stale'>;

const createVariantProof = (dependencies: readonly MaterializerDependency[]) => {
  const materializer: Materializer<VariantInput, string[], Freshness> = {
    id: 'variant-proof',
    version: '1',
    affectedBy: changedInputs => ({
      status: 'known',
      outputs: dependencies.flatMap(({ input, outputs }) =>
        changedInputs.includes(input)
          ? outputs
          : outputs.filter(output => changedInputs.includes(output)),
      ),
    }),
    derive: async ({ revisions, publications }, context) => {
      const affected = context.affectedOutputs;
      const updates = Object.fromEntries(
        dependencies.flatMap(({ input, outputs }) =>
          outputs
            .filter(output => affected === null || affected.includes(output))
            .map(output => {
              const publication = publications[output];
              const freshness = publication
                ? publication.derivedFrom === revisions[input]
                  ? 'current'
                  : 'stale'
                : 'missing';
              return [output, freshness] as const;
            }),
        ),
      );
      return {
        acceptedFrontier: context.sourceFrontier,
        state: { ...context.previous?.state, ...updates },
        artifacts: Object.keys(updates),
        changes: [],
        dependencies,
        diagnostics: [],
      };
    },
  };
  return createReplicatedVersionedMaterializerRunner(materializer);
};

describe('derived variant publication proof', () => {
  it('rechecks only the translation of the edited BookOps block', async () => {
    const runner = createVariantProof([
      { input: 'intro.fr', outputs: ['intro.en'] },
      { input: 'chapter.fr', outputs: ['chapter.en'] },
    ]);
    const input = {
      revisions: { 'intro.fr': 'intro-1', 'chapter.fr': 'chapter-1' },
      publications: {
        'intro.en': { revision: 'en-intro-1', derivedFrom: 'intro-1' },
        'chapter.en': { revision: 'en-chapter-1', derivedFrom: 'chapter-1' },
      },
    };
    await runner.run({ mode: 'rebuild', input, sourceFrontier: 'book-1' });
    const run = await runner.run({
      mode: 'incremental',
      input: { ...input, revisions: { ...input.revisions, 'chapter.fr': 'chapter-2' } },
      delta: ['chapter.fr'],
      baseSourceFrontier: 'book-1',
      sourceFrontier: 'book-2',
    });

    expect(run.output?.artifacts).toEqual(['chapter.en']);
    expect(run.output?.state).toEqual({ 'intro.en': 'current', 'chapter.en': 'stale' });
  });

  it('rechecks Beanie audio when its published text changes', async () => {
    const runner = createVariantProof([
      { input: 'line.en', outputs: ['line.es', 'audio.en'] },
      { input: 'line.es', outputs: ['audio.es'] },
    ]);
    const publications = {
      'line.es': { revision: 'es-1', derivedFrom: 'en-1' },
      'audio.en': { revision: 'recording-1', derivedFrom: 'en-1' },
      'audio.es': { revision: 'studio-file-1', derivedFrom: 'es-1' },
    };
    await runner.run({
      mode: 'rebuild',
      input: { revisions: { 'line.en': 'en-1', 'line.es': 'es-1' }, publications },
      sourceFrontier: 'scene-1',
    });
    const originalEdit = await runner.run({
      mode: 'incremental',
      input: { revisions: { 'line.en': 'en-2', 'line.es': 'es-1' }, publications },
      delta: ['line.en'],
      baseSourceFrontier: 'scene-1',
      sourceFrontier: 'scene-2',
    });

    expect(originalEdit.output?.artifacts).toEqual(['line.es', 'audio.en']);
    expect(originalEdit.output?.state).toEqual({
      'line.es': 'stale',
      'audio.en': 'stale',
      'audio.es': 'current',
    });

    const retranslation = await runner.run({
      mode: 'incremental',
      input: {
        revisions: { 'line.en': 'en-2', 'line.es': 'es-2' },
        publications: { ...publications, 'line.es': { revision: 'es-2', derivedFrom: 'en-2' } },
      },
      delta: ['line.es'],
      baseSourceFrontier: 'scene-2',
      sourceFrontier: 'scene-3',
    });

    expect(retranslation.output?.artifacts).toEqual(['line.es', 'audio.es']);
    expect(retranslation.output?.state).toEqual({
      'line.es': 'current',
      'audio.en': 'stale',
      'audio.es': 'stale',
    });
  });
});
