// The board's files at the newest commit, for the person's download of their tiles
// (runner/src/export.ts), in real temporary git repositories; and the trigger `export` answered
// through the runner on the hub's path, with a secret of the workspace in a file that is then left
// out. What the hub does with it is hub/test/export.test.ts's.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXPORT_FILE_MAX_BYTES, EXPORT_FILES_MAX, EXPORT_LEFT_MAX } from '@tilee/rules/export-names';
import { buildExport, exportBody, exportFailedBody, type BuiltExport } from '../src/export.ts';
import { Git } from '../src/git.ts';
import { HubClient } from '../src/hub.ts';
import { createLauncher } from '../src/process.ts';
import { Runner } from '../src/runner.ts';
import { cleanupTmp, commitAll, git, gitEnv, initRepo, memoryLogger, tmpDir, write } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

/** A made-up key of a tile's script, as the secrets store keeps it. */
const KEY = 'sk-made-up-runner-7c1e04b9d2a6';
const BOARD = { version: 1, title: 'Ann', pinned: [{ widget: 'notes', x: 0, y: 0, w: 6, h: 4, subTiles: [{ widget: 'chart', x: 0, y: 0, w: 6, h: 4 }] }, { widget: 'keys', x: 6, y: 0, w: 3, h: 3 }] };

/** A board as a workspace has it: tiles, files that are not tiles, names with a dot, a link, a change not committed. */
function workspace() {
  const root = tmpDir('export-');
  const dir = path.join(root, 'board');
  const home = path.join(root, 'home');
  fs.mkdirSync(dir);
  fs.mkdirSync(home);
  const env = gitEnv(home);
  initRepo(dir, env);
  write(dir, 'board.json', `${JSON.stringify(BOARD, null, 2)}\n`);
  write(dir, 'theme.json', '{ "version": 1, "mode": "dark" }\n');
  write(dir, 'widgets/notes/widget.json', JSON.stringify({ version: 1, title: 'Notes', refresh: { command: './refresh.mjs', every: '1h' } }));
  write(dir, 'widgets/notes/index.html', '<p>notes</p>');
  write(dir, 'widgets/notes/refresh.mjs', '#!/usr/bin/env node\nconsole.log(1)\n', 0o755);
  write(dir, 'widgets/notes/lib/helper.py', 'def helper():\n    return 1\n');
  write(dir, 'widgets/notes/Straße und Café.md', 'Ümlaute\n');
  write(dir, 'widgets/chart/widget.json', JSON.stringify({ version: 1, title: 'Chart' }));
  write(dir, 'widgets/chart/index.html', '<canvas></canvas>');
  write(dir, 'widgets/keys/widget.json', JSON.stringify({ version: 1, title: 'Keys' }));
  write(dir, 'widgets/keys/index.html', '<p>keys</p>');
  write(dir, 'widgets/keys/config.txt', `key=${KEY}\n`);
  // Not tiles: the assistant's files, a site, the manual, the board's tool, a file beside the tiles.
  write(dir, 'AGENTS.md', '# agents\n');
  write(dir, 'ASSISTANT.md', '# assistant\n');
  write(dir, 'notes/assistant.md', 'what the assistant noted\n');
  write(dir, 'sites/blog/index.html', '<p>blog</p>');
  write(dir, 'bin/board', '#!/bin/sh\n', 0o755);
  write(dir, 'widgets/README.md', '# widgets\n');
  // Names that start with a dot: left out without a word.
  write(dir, '.gitignore', 'node_modules\n');
  write(dir, 'widgets/notes/.env', `KEY=${KEY}\n`);
  write(dir, 'widgets/notes/.cache/x.json', '{}');
  write(dir, 'widgets/.hidden/index.html', '<p>hidden</p>');
  // A link to an agent's sign-in in the home: named, never followed.
  write(home, '.claude/credentials.json', '{"token":"made-up-sign-in-55e1"}');
  fs.symlinkSync(path.join(home, '.claude/credentials.json'), path.join(dir, 'widgets/notes/login.json'));
  commitAll(dir, env, 'Initial board');
  // A change that is not committed is not in it.
  write(dir, 'widgets/notes/draft.txt', 'not committed\n');
  write(dir, 'widgets/notes/index.html', '<p>notes, changed</p>');
  return { root, dir, home, env, g: new Git(dir, env) };
}

const paths = (built: BuiltExport) => built.files.map((f) => f.path).sort();
const textOf = (built: BuiltExport, rel: string) => built.files.find((f) => f.path === rel)?.bytes.toString('utf8');

/** Adds entries to the index as git keeps them, whatever the file system takes, and commits. */
function commitEntries(dir: string, env: NodeJS.ProcessEnv, entries: Array<{ mode: string; oid: string; path: string }>, message: string): void {
  const input = entries.map((e) => `${e.mode} ${e.oid}\t${e.path}\0`).join('');
  execGit(dir, env, ['update-index', '--add', '-z', '--index-info'], input);
  git(dir, env, 'commit', '--quiet', '-m', message);
}
function blob(dir: string, env: NodeJS.ProcessEnv, content: string | Buffer): string {
  return execGit(dir, env, ['hash-object', '-w', '--stdin'], content).trim();
}
function execGit(dir: string, env: NodeJS.ProcessEnv, args: string[], input: string | Buffer): string {
  return execFileSync('git', args, { cwd: dir, env, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

describe('the board’s files at the newest commit', () => {
  it('holds board.json, theme.json and every regular file of a tile’s folder with its mode, and nothing else', async () => {
    const { dir, env, g } = workspace();
    const built = await buildExport(g);
    expect(built.commit).toBe(git(dir, env, 'rev-parse', 'HEAD'));
    expect(paths(built)).toEqual([
      'board.json',
      'theme.json',
      'widgets/chart/index.html',
      'widgets/chart/widget.json',
      'widgets/keys/config.txt',
      'widgets/keys/index.html',
      'widgets/keys/widget.json',
      'widgets/notes/Straße und Café.md',
      'widgets/notes/index.html',
      'widgets/notes/lib/helper.py',
      'widgets/notes/refresh.mjs',
      'widgets/notes/widget.json',
    ]);
    // At the newest commit: the change that waits is not in it.
    expect(textOf(built, 'widgets/notes/index.html')).toBe('<p>notes</p>');
    expect(built.files.filter((f) => f.exec).map((f) => f.path)).toEqual(['widgets/notes/refresh.mjs']);
    // The link is named, not followed.
    expect(built.left).toEqual([{ path: 'widgets/notes/login.json', why: 'link' }]);
    expect(built.leftMore).toBe(0);
    expect(Buffer.concat(built.files.map((f) => f.bytes)).toString('utf8')).not.toContain('made-up-sign-in-55e1');
  });

  it('leaves out a file that holds the value of a secret, and names it', async () => {
    const { g } = workspace();
    const built = await buildExport(g, (text) => (text.includes(KEY) ? 'TILE_KEY' : null));
    expect(paths(built)).not.toContain('widgets/keys/config.txt');
    expect(built.left).toContainEqual({ path: 'widgets/keys/config.txt', why: 'secret' });
    expect(Buffer.concat(built.files.map((f) => f.bytes)).toString('utf8')).not.toContain(KEY);
  });

  it('within its bounds: a file too large, too many files, too much in all, a name it does not take, the same name twice, another repository', async () => {
    const { dir, env, g } = workspace();
    const small = blob(dir, env, 'x');
    const large = blob(dir, env, Buffer.alloc(EXPORT_FILE_MAX_BYTES, 0x61));
    const tooLarge = blob(dir, env, Buffer.alloc(EXPORT_FILE_MAX_BYTES + 1, 0x62));
    const commit = git(dir, env, 'rev-parse', 'HEAD');
    commitEntries(
      dir,
      env,
      [
        { mode: '100644', oid: tooLarge, path: 'widgets/big/huge.bin' },
        // Six of 5 MB and more than 32 MB in all: the seventh does not fit, a small one after it does.
        ...Array.from({ length: 7 }, (_, i) => ({ mode: '100644', oid: large, path: `widgets/big/part${i}.bin` })),
        { mode: '100644', oid: small, path: 'widgets/big/small.txt' },
        { mode: '100644', oid: small, path: 'widgets/names/a:b.txt' },
        { mode: '100644', oid: small, path: 'widgets/names/x\u202egnp.exe' },
        { mode: '100644', oid: small, path: 'widgets/names/trailing.' },
        { mode: '100644', oid: small, path: 'widgets/names/Same.txt' },
        { mode: '100644', oid: small, path: 'widgets/names/same.txt' },
        { mode: '160000', oid: commit, path: 'widgets/names/vendor' },
      ],
      'Bounds',
    );
    const built = await buildExport(g);
    const why = Object.fromEntries(built.left.map((l) => [l.path, l.why]));
    expect(why).toEqual({
      'widgets/big/huge.bin': 'too_large',
      'widgets/big/part6.bin': 'total',
      'widgets/names/a:b.txt': 'name',
      // Shown without what turns text around.
      'widgets/names/x?gnp.exe': 'name',
      'widgets/names/trailing.': 'name',
      // git sorts capitals first: the first of the two names is taken.
      'widgets/names/same.txt': 'same_name',
      'widgets/names/vendor': 'link',
      'widgets/notes/login.json': 'link',
    });
    expect(paths(built)).toContain('widgets/big/small.txt');
    expect(paths(built)).toContain('widgets/names/Same.txt');
    expect(built.files.reduce((sum, f) => sum + f.bytes.length, 0)).toBeLessThanOrEqual(32 * 1024 * 1024);
  }, 60_000);

  it('at most 2,000 files, and at most 200 named as left out; the rest is counted', async () => {
    const { dir, env, g } = workspace();
    const small = blob(dir, env, 'x');
    const have = (await buildExport(g)).files.length;
    commitEntries(
      dir,
      env,
      [
        ...Array.from({ length: EXPORT_FILES_MAX - have + 3 }, (_, i) => ({ mode: '100644', oid: small, path: `widgets/many/f${String(i).padStart(5, '0')}.txt` })),
        ...Array.from({ length: EXPORT_LEFT_MAX + 5 }, (_, i) => ({ mode: '100644', oid: small, path: `widgets/odd/bad:${String(i).padStart(4, '0')}` })),
      ],
      'Many',
    );
    const built = await buildExport(g);
    expect(built.files).toHaveLength(EXPORT_FILES_MAX);
    expect(built.left).toHaveLength(EXPORT_LEFT_MAX);
    // 1 link, 3 beyond the count, 205 names: 200 named, 9 counted.
    expect(built.left.length + built.leftMore).toBe(1 + 3 + EXPORT_LEFT_MAX + 5);
    expect(built.left.filter((l) => l.why === 'too_many')).toHaveLength(3);
  }, 60_000);

  it('an empty repository has no files; the body names the files, then their bytes, and says why when there are none', async () => {
    const root = tmpDir('export-empty-');
    const env = gitEnv(path.join(root, 'home'));
    fs.mkdirSync(path.join(root, 'home'));
    initRepo(root, env);
    expect(await buildExport(new Git(root, env))).toEqual({ commit: null, files: [], left: [], leftMore: 0 });

    const built: BuiltExport = {
      commit: 'a'.repeat(40),
      files: [
        { path: 'board.json', bytes: Buffer.from('{}'), exec: false },
        { path: 'widgets/a/run.sh', bytes: Buffer.from('#!/bin/sh\n'), exec: true },
      ],
      left: [{ path: 'widgets/a/b.bin', why: 'too_large' }],
      leftMore: 2,
    };
    const body = exportBody(built);
    const line = body.indexOf(0x0a);
    expect(JSON.parse(body.subarray(0, line).toString('utf8'))).toEqual({
      version: 1,
      commit: 'a'.repeat(40),
      files: [
        { path: 'board.json', size: 2 },
        { path: 'widgets/a/run.sh', size: 10, exec: true },
      ],
      left: [{ path: 'widgets/a/b.bin', why: 'too_large' }],
      leftMore: 2,
    });
    expect(body.subarray(line + 1).toString('utf8')).toBe('{}#!/bin/sh\n');
    expect(JSON.parse(exportFailedBody(`git failed ${'x'.repeat(500)}`).toString('utf8'))).toEqual({ version: 1, error: `git failed ${'x'.repeat(289)}` });
  });
});

describe('the trigger export through the runner', () => {
  async function start() {
    const ws = workspace();
    const secretsFile = path.join(ws.home, '.board', 'secrets.json');
    write(path.dirname(secretsFile), 'secrets.json', JSON.stringify({ version: 1, secrets: { TILE_KEY: { value: KEY, updatedAt: new Date().toISOString() } } }), 0o600);
    const hub = new MockHub({ routineTickMs: 0 });
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const log = memoryLogger();
    const runner = new Runner({ dir: ws.dir, git: ws.g, hub: new HubClient(hub.url, token), log, launch: createLauncher(ws.env), secretsFile, timings: { pollMs: 200, retryMinMs: 50, retryMaxMs: 400 } });
    cleanups.push(() => runner.stop());
    await runner.start();
    await hub.waitFor(() => hub.online('ann') && hub.user('ann').snapshots.published, 10_000, 'runner ready');
    return { ...ws, hub, log };
  }

  it('answers the trigger on its own path with the files at the newest commit, a secret’s file left out', async () => {
    const { hub, dir, env } = await start();
    const asked = hub.askExport('ann');
    const body = await asked.body;
    const line = body.indexOf(0x0a);
    const header = JSON.parse(body.subarray(0, line).toString('utf8')) as { version: number; commit: string; files: { path: string; size: number; exec?: boolean }[]; left: { path: string; why: string }[] };
    expect(header.version).toBe(1);
    expect(header.commit).toBe(git(dir, env, 'rev-parse', 'HEAD'));
    expect(header.files.map((f) => f.path)).not.toContain('widgets/keys/config.txt');
    expect(header.files.map((f) => f.path)).toContain('widgets/notes/refresh.mjs');
    expect(header.left).toEqual(expect.arrayContaining([{ path: 'widgets/keys/config.txt', why: 'secret' }, { path: 'widgets/notes/login.json', why: 'link' }]));
    expect(body.subarray(line + 1).length).toBe(header.files.reduce((sum, f) => sum + f.size, 0));
    // Looked for by content: the key in none of its forms, the sign-in not at all.
    const all = body.toString('utf8');
    for (const value of [KEY, Buffer.from(KEY).toString('base64'), encodeURIComponent(KEY), 'made-up-sign-in-55e1', 'what the assistant noted']) expect(all).not.toContain(value);
    // Answered on its own path, never as a trigger's result.
    await new Promise((r) => setTimeout(r, 300));
    expect(hub.seen.filter((s) => s.path === `/api/workspace/triggers/${asked.id}/result`)).toEqual([]);
    expect(hub.seen.filter((s) => s.method === 'PUT' && s.path.startsWith('/api/workspace/export/')).map((s) => s.by)).toEqual(['workspace']);
  }, 30_000);

  it('does not answer an id that is not the hub’s', async () => {
    const { hub, log } = await start();
    hub.sendTrigger('ann', { type: 'export', id: '../../api/workspace/secrets' } as never, false);
    await new Promise((r) => setTimeout(r, 500));
    expect(hub.seen.filter((s) => s.method === 'PUT' && s.path.includes('export'))).toEqual([]);
    expect(log.lines.join('\n')).not.toContain('export.sent');
  }, 30_000);
});
