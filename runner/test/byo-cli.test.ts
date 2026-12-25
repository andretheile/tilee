// A workspace of one's own:
// - Hub snapshot seeding on first start (preserving Hub-native tiles/theme without overwriting)
// - (compose.workspace.yaml against scripts/add-workspace: own-machine.test.ts.)

import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isHandoverPath } from '@tilee/rules/board-rules';
import { Git } from '../src/git.ts';
import { prepareWorkspace } from '../src/init.ts';
import { cleanupTmp, memoryLogger, RUNNER_DIR, tmpDir } from './helpers.ts';

const REPO_ROOT = path.resolve(RUNNER_DIR, '..');
const TEMPLATE_DIR = path.join(REPO_ROOT, 'workspace-template');

afterEach(() => {
  cleanupTmp();
});

function tmp(prefix: string): string {
  return tmpDir(`${prefix}-`);
}

describe('Hub-native snapshot seeding on first workspace start', () => {
  it('validates allowed snapshot paths strictly and rejects traversal or scripts', () => {
    expect(isHandoverPath('board.json')).toBe(true);
    expect(isHandoverPath('theme.json')).toBe(true);
    expect(isHandoverPath('looks/old-cookbook.json')).toBe(true);
    expect(isHandoverPath('widgets/todo/index.html')).toBe(true);
    expect(isHandoverPath('widgets/todo/widget.json')).toBe(true);
    expect(isHandoverPath('../escape.txt')).toBe(false);
    expect(isHandoverPath('widgets/../board.json')).toBe(false);
    expect(isHandoverPath('looks/../theme.json')).toBe(false);
    expect(isHandoverPath('widgets/todo/refresh.sh')).toBe(false);
    expect(isHandoverPath('bin/board')).toBe(false);
  });

  it('seeds an empty workspace with the Hub snapshot while still installing template tooling', async () => {
    const dir = tmp('seed-ws');
    const log = memoryLogger();
    const git = new Git(dir, { ...process.env, HOME: dir });

    const seedBoard = JSON.stringify({ version: 1, title: 'My Hub Board', pinned: [{ widget: 'shopping', x: 0, y: 0, w: 4, h: 4 }] }, null, 2);
    const seedTheme = JSON.stringify({ version: 1, mode: 'dark', style: 'neon', accent: '#24e1f0', density: 'compact' }, null, 2);
    const seedHtml = '<!doctype html><html><body>Shopping</body></html>';
    const seedManifest = JSON.stringify({ version: 1, title: 'Shopping', size: { w: 4, h: 4 }, dataVersion: 1 }, null, 2);

    const { created } = await prepareWorkspace({
      dir,
      templateDir: TEMPLATE_DIR,
      hubUrl: 'https://board.example.org',
      git,
      log,
      // The hand-over the hub answers while the account's mark is set.
      fetchHandover: async () => ({
        id: 'a'.repeat(40),
        files: {
          'board.json': seedBoard,
          'theme.json': seedTheme,
          'widgets/shopping/index.html': seedHtml,
          'widgets/shopping/widget.json': seedManifest,
          // Malicious or non-snapshot paths must be silently ignored.
          '../outside.txt': 'nope',
          'widgets/shopping/refresh.sh': '#!/bin/sh\necho nope',
        },
      }),
    });

    expect(created).toBe(true);
    expect(await fs.readFile(path.join(dir, 'board.json'), 'utf8')).toBe(seedBoard);
    expect(await fs.readFile(path.join(dir, 'theme.json'), 'utf8')).toBe(seedTheme);
    expect(await fs.readFile(path.join(dir, 'widgets/shopping/index.html'), 'utf8')).toBe(seedHtml);
    expect(await fs.readFile(path.join(dir, 'widgets/shopping/widget.json'), 'utf8')).toBe(seedManifest);
    // The template adds no widget to the user's Hub board.
    expect(await fs.readdir(path.join(dir, 'widgets'))).toEqual(['shopping']);
    // Script and traversal files must NOT exist.
    await expect(fs.access(path.join(dir, 'widgets/shopping/refresh.sh'))).rejects.toThrow();
    await expect(fs.access(path.join(dir, '..', 'outside.txt'))).rejects.toThrow();
    // Tooling from template (AGENTS.md, bin/board) IS present.
    await expect(fs.access(path.join(dir, 'AGENTS.md'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(dir, 'bin/board'))).resolves.toBeUndefined();
    // Initial git commit was created cleanly.
    expect(await git.head()).toMatch(/^[0-9a-f]{40}$/);
  });
});
