import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { workspaceFileTools } from './workspace-files.js';

it('limits listing and access to selected paths and excludes symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ontahi-files-'));
  try {
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'src', 'solution.wlk'), 'class Pepita {}');
    await writeFile(join(root, 'README.md'), 'Exercise');
    await symlink(join(root, 'README.md'), join(root, 'linked.wlk'));
    await symlink(tmpdir(), join(root, 'outside'));
    const [list, read, patch] = await workspaceFileTools({
      root,
      allow: ['list', 'read', 'applyPatch'],
      include: path => path.endsWith('.wlk'),
    });
    expect(await list.run({})).toEqual(['src/solution.wlk']);
    expect(await read.run({ path: 'src/solution.wlk' })).toBe('class Pepita {}');
    await expect(read.run({ path: '../solution.wlk' })).rejects.toThrow('relative');
    await expect(read.run({ path: 'README.md' })).rejects.toThrow('permitted');
    await expect(read.run({ path: 'linked.wlk' })).rejects.toThrow();
    await expect(
      patch.run({ path: 'outside/solution.wlk', before: null, after: '' }),
    ).rejects.toThrow('symbolic links');
    expect(
      (await workspaceFileTools({ root, allow: ['read', 'read'] })).map(tool => tool.name),
    ).toEqual(['readFile']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('creates exclusively, serializes competing edits, and rejects ambiguous or stale replacements', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ontahi-files-'));
  try {
    const [patch] = await workspaceFileTools({ root, allow: ['applyPatch'] });
    const path = 'solution.wlk';
    const original = 'class Pepita {}';
    await expect(patch.run({ path, before: null, after: original })).resolves.toEqual({
      path,
      created: true,
    });
    await expect(patch.run({ path, before: null, after: '' })).rejects.toMatchObject({
      code: 'EEXIST',
    });

    await expect(patch.run({ path, before: 'class Otra {}', after: '' })).rejects.toThrow(
      'exactly one',
    );
    await expect(patch.run({ path, before: 's', after: '' })).rejects.toThrow('exactly one');
    const edits = await Promise.allSettled([
      patch.run({ path, before: '{}', after: '{ var energia = 0 }' }),
      patch.run({ path, before: '{}', after: '{ var energia = 2 }' }),
    ]);
    expect(edits.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(await readFile(join(root, path), 'utf8')).toBe('class Pepita { var energia = 0 }');
    await expect(patch.run({ path, before: '0', after: '0' })).resolves.toEqual({
      path,
      changed: false,
    });
    await expect(patch.run({ path, before: '0', after: 'x'.repeat(256 * 1024) })).rejects.toThrow(
      'size limit',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
