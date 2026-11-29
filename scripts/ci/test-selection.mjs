import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { relative } from 'node:path';

const run = (command, args) =>
  execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trimEnd();

const projects = filters =>
  JSON.parse(run('pnpm', ['-r', ...filters, 'list', '--depth', '-1', '--json'])).filter(
    project => relative(process.cwd(), project.path) !== '',
  );

const select = (base, head) => {
  const mergeBase = run('git', ['merge-base', base, head]);
  // Treat renames as a deletion and an addition to account for both owners.
  const paths = run('git', ['diff', '--no-renames', '--name-only', '-z', mergeBase, head, '--'])
    .split('\0')
    .filter(path => path && !path.endsWith('.md'));
  if (paths.length === 0) return { mode: 'none', mergeBase, changed: [], tests: [] };

  const workspace = projects([]).sort((a, b) => b.path.length - a.path.length);
  const changed = new Set();
  for (const path of paths) {
    if (path.endsWith('/package.json')) {
      return { mode: 'full', mergeBase, reason: 'Workspace package manifest changed' };
    }
    const owner = workspace.find(project =>
      path.startsWith(`${relative(process.cwd(), project.path)}/`),
    );
    if (!owner) return { mode: 'full', mergeBase, reason: 'Changes outside workspace projects' };
    changed.add(owner.name);
  }

  const tests = projects([...changed].flatMap(name => ['--filter', `...${name}`]))
    .filter(
      project => JSON.parse(readFileSync(`${project.path}/package.json`, 'utf8')).scripts?.test,
    )
    .map(project => project.name)
    .sort((a, b) => a.localeCompare(b, 'en'));
  return {
    mode: 'affected',
    mergeBase,
    changed: [...changed].sort((a, b) => a.localeCompare(b, 'en')),
    tests,
  };
};

let selection;
try {
  const [base, head] = process.argv.slice(2);
  selection = select(base, head);
} catch (error) {
  console.error(error.message);
  selection = { mode: 'full', reason: 'Could not resolve the diff or workspace graph' };
}

console.log(JSON.stringify(selection, null, 2));
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    [
      '### pnpm test selection (informational)',
      '',
      `- Mode: ${selection.mode}`,
      selection.mergeBase && `- Merge base: \`${selection.mergeBase}\``,
      selection.reason && `- Reason: ${selection.reason}`,
      selection.changed && `- Changed projects: ${selection.changed.join(', ') || 'none'}`,
      selection.tests && `- Selected tests: ${selection.tests.join(', ') || 'none'}`,
      '',
    ]
      .filter(line => line !== undefined)
      .join('\n') + '\n',
  );
}
