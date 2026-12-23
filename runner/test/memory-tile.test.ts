// The tile of what the assistant knows ("kind": "memory") on the workspace side: the runner writes it on
// the person's press and nothing of the notes with it, a board gets one, no snapshot and no schedule
// takes more of its folder than the widget.json, and bin/board knows it, checks it as the hub does and
// keeps it out of the library.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { hasOwnPage, memoryManifest, tileKind, tileReach } from '@tilee/rules/tile-kinds';
import type { Problem } from '../../hub/src/shared/types.ts';
import { validateManifest } from '../../hub/src/validate.ts';
import { Git } from '../src/git.ts';
import { HubClient } from '../src/hub.ts';
import { readRefreshEntries } from '../src/manifest.ts';
import { createLauncher } from '../src/process.ts';
import { Runner } from '../src/runner.ts';
import { buildDraft } from '../src/snapshot.ts';
import { takeMemoryTile } from '../src/take.ts';
import { cleanupTmp, commitAll, git, gitEnv, initRepo, memoryLogger, runBoard, templateWithTiles, tmpDir, write } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});
afterAll(cleanupTmp);

const NOTE = 'Blue-heron-7731';
const FILE = 'widgets/memory/widget.json';
const BOARD = { version: 1, title: 'Ann', pinned: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3 }], custom: { kept: true } };

function setup() {
  const dir = tmpDir();
  const env = gitEnv(tmpDir('home-'));
  initRepo(dir, env);
  write(dir, 'board.json', `${JSON.stringify(BOARD, null, 2)}\n`);
  write(dir, 'widgets/notes/widget.json', JSON.stringify({ version: 1, title: 'Notes' }));
  write(dir, 'widgets/notes/index.html', '<p>notes</p>');
  write(dir, 'memory/board/anna.md', `# Anna\n\n- ${NOTE}\n`);
  const base = commitAll(dir, env, 'Initial board');
  return { dir, env, g: new Git(dir, env), base };
}
const press = (change: Record<string, unknown> = {}) => ({ id: 't1', type: 'memory-tile', avoid: [], ...change });
const pinned = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).pinned as { widget: string }[];

describe('the press that puts it on the board', () => {
  it('writes its widget.json and nothing else, in one commit, with its tile in the first free spot', async () => {
    const { dir, env, g, base } = setup();
    expect(await takeMemoryTile(g, press())).toMatchObject({ ok: true, widget: 'memory' });
    expect(fs.readFileSync(path.join(dir, FILE), 'utf8')).toBe(memoryManifest());
    expect(fs.readdirSync(path.join(dir, 'widgets/memory'))).toEqual(['widget.json']);
    expect(pinned(dir)).toEqual([...BOARD.pinned, { widget: 'memory', x: 4, y: 0, w: 4, h: 4 }]);
    expect(git(dir, env, 'rev-parse', 'HEAD~1')).toBe(base);
    expect(git(dir, env, 'log', '-1', '--format=%s')).toBe('Add widgets/memory/, what the assistant knows');
    expect(git(dir, env, 'show', '--format=', 'HEAD')).not.toContain(NOTE);
    expect(git(dir, env, 'status', '--porcelain')).toBe('');
  });

  it('takes the next name where a tile, a file or kept contents have this one', async () => {
    const { dir, g } = setup();
    write(dir, 'widgets/memory/widget.json', JSON.stringify({ version: 1, title: 'A game of pairs' }));
    expect(await takeMemoryTile(g, press({ avoid: ['memory-2'] }))).toMatchObject({ ok: true, widget: 'memory-3' });
    expect(JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8')).title).toBe('A game of pairs');
  });

  it('writes nothing where the board has one, on it or off it, under whatever name', async () => {
    const { dir, env, g } = setup();
    write(dir, 'widgets/what-i-know/widget.json', memoryManifest());
    const base = commitAll(dir, env, 'One is there');
    expect(await takeMemoryTile(g, press())).toMatchObject({ ok: false, messageSaid: { code: 'take.memory_there', values: { name: 'what-i-know' } } });
    expect(fs.existsSync(path.join(dir, 'widgets/memory'))).toBe(false);
    expect(git(dir, env, 'rev-parse', 'HEAD')).toBe(base);
  });

  it('takes nothing else of the trigger: no file, no name, no title', async () => {
    const { dir, g } = setup();
    const more = { name: '../x', title: NOTE, files: [{ path: 'index.html', content: NOTE }], place: false };
    expect(await takeMemoryTile(g, press(more))).toMatchObject({ ok: true, widget: 'memory' });
    expect(fs.readFileSync(path.join(dir, FILE), 'utf8')).toBe(memoryManifest());
    for (const avoid of ['memory', { memory: true }]) expect((await takeMemoryTile(g, press({ avoid }))).ok).toBe(false);
  });

  it('goes through the runner and the hub: the draft has it before the answer, and it holds nothing of the notes', async () => {
    const { dir, env } = setup();
    const hub = new MockHub({ routineTickMs: 0 });
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const client = new HubClient(hub.url, token);
    expect(client.knows.has('memory')).toBe(true);
    const runner = new Runner({ dir, git: new Git(dir, env), hub: client, log: memoryLogger(), launch: createLauncher(env), timings: { pollMs: 200, retryMinMs: 50, retryMaxMs: 400 } });
    await runner.start();
    cleanups.push(() => runner.stop());
    const user = hub.user('ann');
    await hub.waitFor(() => hub.online('ann') && user.snapshots.published, 10_000, 'runner ready');
    expect(await hub.sendTrigger('ann', { type: 'memory-tile', avoid: [] } as never).outcome).toMatchObject({ ok: true, widget: 'memory' });
    expect(user.snapshots.draft?.files[FILE]).toBe(memoryManifest());
    await hub.waitFor(() => user.snapshots.published?.commit === git(dir, env, 'rev-parse', 'HEAD'), 10_000, 'the new HEAD published');
    expect(user.snapshots.published?.files[FILE]).toBe(memoryManifest());
    expect(JSON.stringify([user.snapshots.draft?.files, user.snapshots.published?.files])).not.toContain(NOTE);
  });
});

describe('what goes up of its folder', () => {
  it('is widget.json alone: a page or a script beside it stays, and nothing is scheduled', async () => {
    const { dir, g } = setup();
    write(dir, FILE, JSON.stringify({ ...JSON.parse(memoryManifest()), refresh: { command: './refresh.mjs', every: '1h' } }));
    write(dir, 'widgets/memory/index.html', `<p>${NOTE}</p>`);
    write(dir, 'widgets/memory/refresh.mjs', `console.log('${NOTE}')`, 0o755);
    const { snapshot } = await buildDraft(dir, null);
    expect(Object.keys(snapshot.files).filter((f) => f.startsWith('widgets/memory/'))).toEqual([FILE]);
    expect(JSON.stringify(snapshot)).not.toContain(NOTE);
    const { entries } = await readRefreshEntries(dir, g.files);
    expect(entries.get('memory')).toMatchObject({ error: expect.stringContaining('shows what the assistant knows') });
  });
});

describe('bin/board', () => {
  const workspace = (files: Record<string, unknown> = {}) => {
    const dir = tmpDir('cli-memory-');
    templateWithTiles(dir);
    for (const [file, content] of Object.entries({ [FILE]: memoryManifest(), ...files })) write(dir, file, typeof content === 'string' ? content : JSON.stringify(content));
    return dir;
  };
  const offline = (dir: string, args: string[], env: Record<string, string> = {}) => runBoard(dir, args, { BOARD_HUB_URL: 'http://127.0.0.1:9', ...env });
  const problems = async (dir: string) => (await offline(dir, ['check'])).stdout.split('\n').filter((line) => /widgets\/(memory|again)\//.test(line));

  it('takes it as it is, names what it is, and keeps it out of the library', async () => {
    const dir = workspace();
    expect(await problems(dir)).toEqual([]);
    expect((await offline(dir, ['widgets'])).stdout).toMatch(/memory\s+"Memory".*what the assistant knows, for its owner alone/);
    const prepared = await offline(dir, ['library', 'prepare', 'memory'], { BOARD_RUN_MODE: 'builder', BOARD_TOKEN: 'x' });
    expect(prepared.status).not.toBe(0);
    expect(prepared.stderr).toContain('for the user alone');
    expect(fs.existsSync(path.join(dir, 'offers'))).toBe(false);
  });

  it('finds what is wrong with one', async () => {
    const dir = workspace({ [FILE]: { ...JSON.parse(memoryManifest()), refresh: { command: './refresh.mjs', every: '1h' } }, 'widgets/memory/index.html': '<p>x</p>', 'widgets/again/widget.json': memoryManifest() });
    write(dir, 'widgets/memory/refresh.mjs', '#!/usr/bin/env node\n', 0o755);
    const found = await problems(dir);
    expect(found, found.join('\n')).toHaveLength(3);
    expect(found.find((line) => line.includes('index.html'))).toContain('delete it');
    expect(found.some((line) => line.includes(FILE) && line.includes('remove "refresh"'))).toBe(true);
    expect(found.some((line) => line.includes(FILE) && line.includes('widgets/again/ is it'))).toBe(true);
  });

  it('has the same kinds without a page of their own as the rules, and the hub takes the same ones', async () => {
    const template = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../workspace-template/bin/board'), 'utf8');
    const pageless = JSON.parse(/const PAGELESS_KINDS = (\[[^\]]+\])/.exec(template)![1]!.replaceAll("'", '"')) as string[];
    const kinds = [...pageless, 'widget'];
    expect(pageless.every((kind) => tileKind({ kind }) === kind && !hasOwnPage({ kind }))).toBe(true);
    expect(kinds.filter((kind) => tileReach({ kind }) === 'owner')).toEqual(['memory', 'script']);
    const list: Problem[] = [];
    validateManifest({ version: 1, title: 'x', kind: 'nothing' }, 'widgets/x/widget.json', list);
    for (const kind of kinds) expect(list[0]!.message).toContain(`"${kind}"`);
    expect(list[0]!.message.match(/"[a-z]+"/g)!.filter((word) => word !== '"kind"')).toHaveLength(kinds.length);
  });
});
