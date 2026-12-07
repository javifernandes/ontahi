import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

import { BaseBuilder } from '@workflow/builders';
import { expect, it } from 'vitest';

import { renderVercelWorkflowModules } from './codegen.js';

class NextWorkflowBundle extends BaseBuilder {
  constructor(private readonly fixtureDir: string) {
    super({
      buildTarget: 'next',
      workingDir: fixtureDir,
      dirs: ['.'],
      stepsBundlePath: 'steps.js',
      workflowsBundlePath: 'workflow.js',
      webhookBundlePath: 'webhook.js',
      suppressCreateWorkflowsBundleLogs: true,
    });
  }

  async build() {
    await this.createWorkflowsBundle({
      inputFiles: ['workflow.generated.ts', 'steps.generated.ts'].map(name =>
        join(this.fixtureDir, name),
      ),
      outfile: join(this.fixtureDir, 'workflow.js'),
      bundleFinalOutput: false,
    });
  }
}

it('runs the generated workflow bundle without Node globals and dispatches its Node step', async () => {
  const directory = await mkdtemp(join(process.cwd(), '.workflow-bundle-'));
  try {
    const modules = renderVercelWorkflowModules({
      application: {
        tasks: [{ name: 'importBook', taskId: 'book.import', runtime: 'vercel-workflow' }],
      },
      runtimeImportPath: './host.mjs',
      stepsImportPath: './steps.generated',
      taskRunnerImport: { importPath: './host.mjs', importedIdentifier: 'run' },
    });
    expect(modules.diagnostics).toEqual([]);
    await Promise.all([
      writeFile(join(directory, 'workflow.generated.ts'), modules.workflowSource),
      writeFile(join(directory, 'steps.generated.ts'), modules.stepsSource),
      writeFile(
        join(directory, 'host.mjs'),
        `import { AsyncLocalStorage } from 'node:async_hooks';
const storage = new AsyncLocalStorage();
export const run = ({ runId }) => storage.run(runId, () => storage.getStore());
export const runTaskInVercelWorkflow = run;
`,
      ),
    ]);
    await new NextWorkflowBundle(directory).build();
    const route = await readFile(join(directory, 'workflow.js'), 'utf8');
    const bundle = route.match(/const workflowCode = (`[\s\S]*?`);\n/)?.[1];
    expect(bundle).toBeDefined();

    const host = (await import(pathToFileURL(join(directory, 'host.mjs')).href)) as {
      run: (input: { runId: string }) => string;
    };
    const dispatched: string[] = [];
    const sandbox = {
      [Symbol.for('WORKFLOW_USE_STEP')]: (id: string) => async (input: { runId: string }) => {
        dispatched.push(id);
        return host.run(input);
      },
    };
    const workflows = runInNewContext(
      `eval(${bundle}); globalThis.__private_workflows`,
      sandbox,
    ) as Map<string, (input: { runId: string }) => Promise<unknown>>;
    expect(workflows.size).toBe(1);
    const workflow = [...workflows.values()][0];
    await expect(workflow?.({ runId: 'proof' })).resolves.toBe('proof');
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toContain('bookImportWorkflowTaskStep');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
