import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, readdir, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type WorkspaceFileAction = 'list' | 'read' | 'applyPatch';

export type WorkspaceFileToolsOptions = {
  root: string;
  allow: readonly WorkspaceFileAction[];
  /** Receives a relative path using forward slashes. */
  include?: (path: string) => boolean;
};

const maxBytes = 256 * 1024;
const visible = (name: string) =>
  Boolean(
    name &&
    !name.startsWith('.') &&
    name !== 'node_modules' &&
    !name.includes('\\') &&
    !name.includes(':') &&
    Array.from(name).every(character => (character.codePointAt(0) ?? 0) >= 32),
  );
const text = { type: 'string' as const, maxLength: maxBytes };
type ToolProperty = typeof text | { anyOf: (typeof text | { type: 'null' })[] };

const tool = (
  name: string,
  description: string,
  properties: Record<string, ToolProperty>,
  run: (input: Record<string, unknown>) => Promise<unknown>,
) => ({
  name,
  description,
  inputSchema: {
    type: 'object' as const,
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  },
  run,
});

async function readText(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes)
      throw new Error('Expected a regular file within the size limit.');
    const data = Buffer.allocUnsafe(maxBytes + 1);
    let length = 0;
    while (length < data.length) {
      const { bytesRead } = await handle.read(data, length, data.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > maxBytes) throw new Error('File exceeds the size limit.');
    return {
      text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        data.subarray(0, length),
      ),
      mode: stat.mode & 0o777,
    };
  } finally {
    await handle.close();
  }
}

export async function workspaceFileTools({
  root: directory,
  allow,
  include = () => true,
}: WorkspaceFileToolsOptions) {
  const root = await realpath(directory);
  if (!(await lstat(root)).isDirectory()) throw new Error('Workspace root must be a directory.');
  let writes = Promise.resolve();

  async function pathFor(file: unknown) {
    if (typeof file !== 'string' || !file.split('/').every(visible) || !include(file)) {
      throw new Error('Expected a permitted path relative to the workspace.');
    }
    const target = join(root, file);
    if ((await realpath(dirname(target))) !== dirname(target))
      throw new Error('Workspace paths may not traverse symbolic links.');
    return target;
  }

  async function list(directory: string, prefix: string, files: string[]) {
    const entries = await readdir(directory, { withFileTypes: true });
    // Queue sibling directories so a wide tree does not open many directories at once.
    await entries.reduce(
      (previous, entry) =>
        previous.then(async () => {
          if (!visible(entry.name)) return;
          const relative = prefix + entry.name;
          const path = join(directory, entry.name);
          if (entry.isDirectory() && (await realpath(path)) === path) {
            return list(path, relative + '/', files);
          }
          if (entry.isFile() && include(relative)) files.push(relative);
        }),
      Promise.resolve(),
    );
  }

  async function patch({ path, before, after }: Record<string, unknown>) {
    if (typeof after !== 'string' || (before !== null && (typeof before !== 'string' || !before)))
      throw new Error('Expected a nonempty text match or null, and replacement text.');
    const target = await pathFor(path);
    let updated = after;
    let previous: Awaited<ReturnType<typeof readText>> | undefined;
    if (before !== null) {
      previous = await readText(target);
      const start = previous.text.indexOf(before);
      if (start < 0 || previous.text.includes(before, start + 1))
        throw new Error('Expected exactly one match. Read the current file before retrying.');
      updated = previous.text.slice(0, start) + after + previous.text.slice(start + before.length);
      if (updated === previous.text) return { path, changed: false };
    }
    if (Buffer.byteLength(updated) > maxBytes) throw new Error('File exceeds the size limit.');

    const temporary = join(dirname(target), '.ontahi-' + randomUUID());
    const file = await open(temporary, 'wx', previous?.mode ?? 0o666);
    try {
      try {
        await file.writeFile(updated, 'utf8');
        if (previous) await file.chmod(previous.mode);
      } finally {
        await file.close();
      }
      await pathFor(path);
      if (!previous) {
        await link(temporary, target);
        return { path, created: true };
      }
      if ((await readText(target)).text !== previous.text)
        throw new Error('File changed. Read the current file before retrying.');
      await rename(temporary, target);
      return { path, changed: true };
    } finally {
      await rm(temporary, { force: true });
    }
  }

  const tools = {
    list: tool('listFiles', 'List permitted files in the workspace.', {}, async () => {
      const files: string[] = [];
      await list(root, '', files);
      return files.sort((left, right) => left.localeCompare(right));
    }),
    read: tool(
      'readFile',
      'Read the UTF-8 text of a permitted file.',
      { path: text },
      async ({ path }) => (await readText(await pathFor(path))).text,
    ),
    applyPatch: tool(
      'applyPatch',
      'Replace one exact match of before with after. Use null for before to create a new file.',
      {
        path: text,
        before: { anyOf: [text, { type: 'null' }] },
        after: text,
      },
      input => {
        const result = writes.then(() => patch(input));
        writes = result.then(
          () => {},
          () => {},
        );
        return result;
      },
    ),
  };
  return [...new Set(allow)].map(action => tools[action]);
}
