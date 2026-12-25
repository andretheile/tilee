// A tile whose widget.json names a connector in `runsAt`: its refresh script never runs in the
// workspace, and its files at the latest commit go to the hub for the person's yes and the
// connector: all of the tile's folder but index.html, whole or not at all, never with a secret's
// value; the digest is rules/tile-runs.ts's (the test vector).

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '../src/git.ts';
import { HubClient } from '../src/hub.ts';
import { readRefreshEntries } from '../src/manifest.ts';
import { createLauncher } from '../src/process.ts';
import { Runner } from '../src/runner.ts';
import { tileRunDigest } from '@tilee/rules/tile-runs';
import { buildTileRuns } from '../src/tile-runs.ts';
import { cleanupTmp, commitAll, gitEnv, initRepo, memoryLogger, runBoard, tmpDir, write, writeWorkspace } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const MANIFEST = { version: 1, title: 'Plug', runsAt: 'home', reaches: [{ name: 'plug', label: 'The plug\'s address' }], refresh: { command: './refresh.mjs', every: '5m' } };
const SCRIPT = '#!/usr/bin/env node\nconsole.log(process.env.BOARD_REACH_PLUG);\n';
const SECRET = 'sk-test-0123456789abcdef';

function repo() {
  const dir = tmpDir('ws-');
  const env = gitEnv(tmpDir('home-'));
  initRepo(dir, env);
  writeWorkspace(dir);
  write(dir, 'widgets/plug/index.html', '<p>plug</p>');
  write(dir, 'widgets/plug/widget.json', JSON.stringify(MANIFEST));
  write(dir, 'widgets/plug/refresh.mjs', SCRIPT, 0o755);
  write(dir, 'widgets/plug/lib/parse.mjs', 'export const parse = JSON.parse;\n');
  return { dir, env, git: new Git(dir, env) };
}

describe('the digest', () => {
  it('is the test vector\'s (rules/tile-runs.ts, which the hub applies too)', () => {
    const vector = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'docs', 'test-vectors', 'tile-run.json'), 'utf8')) as { files: { path: string; exec: boolean; content: string }[]; digest: string };
    expect(tileRunDigest(vector.files.map((f) => ({ path: f.path, exec: f.exec, bytes: Buffer.from(f.content, 'base64') })))).toBe(vector.digest);
  });
});

describe('a tile\'s files at a commit', () => {
  it('are all of its folder but index.html, of tiles that name a connector only', async () => {
    const { dir, env, git } = repo();
    const head = commitAll(dir, env, 'Add the plug');
    const built = await buildTileRuns(git, head);
    expect(built.problems).toEqual([]);
    expect([...built.runs.keys()]).toEqual(['plug']);
    const run = built.runs.get('plug')!;
    expect(run.commit).toBe(head);
    expect(run.files.map((f) => [f.path, f.exec]).sort()).toEqual([['lib/parse.mjs', false], ['refresh.mjs', true], ['widget.json', false]]);
    expect(run.digest).toBe(tileRunDigest(run.files));
  });

  it('are not sent at all when one holds a secret\'s value or is a link, and the draft\'s problems say why', async () => {
    const { dir, env, git } = repo();
    write(dir, 'widgets/plug/lib/key.mjs', `export const KEY = '${SECRET}';\n`);
    const head = commitAll(dir, env, 'Add the plug with a key');
    const built = await buildTileRuns(git, head, (text) => (text.includes(SECRET) ? 'PLUG_KEY' : null));
    expect(built.runs.size).toBe(0);
    expect(built.problems).toEqual([{ level: 'error', file: 'widgets/plug/lib/key.mjs', message: expect.stringContaining('PLUG_KEY') }]);
    expect(JSON.stringify(built.problems)).not.toContain(SECRET);

    fs.rmSync(path.join(dir, 'widgets/plug/lib/key.mjs'));
    fs.symlinkSync('/etc/hostname', path.join(dir, 'widgets/plug/lib/host'));
    const linked = await buildTileRuns(git, commitAll(dir, env, 'A link'));
    expect(linked.runs.size).toBe(0);
    expect(linked.problems).toEqual([{ level: 'error', file: 'widgets/plug/lib/host', message: expect.stringContaining('link') }]);
  });

  it('never run in the workspace', async () => {
    const { dir, env } = repo();
    write(dir, 'widgets/weather/widget.json', JSON.stringify({ version: 1, title: 'Weather', refresh: { command: './refresh.mjs', every: '30m' } }));
    write(dir, 'widgets/weather/index.html', '<p>w</p>');
    write(dir, 'widgets/weather/refresh.mjs', SCRIPT, 0o755);
    commitAll(dir, env, 'Two tiles');
    const { entries } = await readRefreshEntries(dir);
    expect([...entries.keys()]).toEqual(['weather']);
  });
});

describe('the runner sends them', () => {
  it('once for each commit that changes them, and deletes them when the tile no longer names a connector', async () => {
    const hub = new MockHub({ routineTickMs: 0 });
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const { dir, env, git } = repo();
    const first = commitAll(dir, env, 'Add the plug');
    const runner = new Runner({ dir, git, hub: new HubClient(hub.url, token), log: memoryLogger(), launch: createLauncher(env), timings: { pollMs: 200, retryMinMs: 50, retryMaxMs: 400 } });
    await runner.start();
    cleanups.push(() => runner.stop());
    const user = hub.user('ann');
    await hub.waitFor(() => user.tileRuns.has('plug'), 10_000, 'the plug\'s files');
    const sent = user.tileRuns.get('plug')!;
    expect(sent.commit).toBe(first);
    expect(sent.files.map((f) => f.path).sort()).toEqual(['lib/parse.mjs', 'refresh.mjs', 'widget.json']);
    expect(Buffer.from(sent.files.find((f) => f.path === 'refresh.mjs')!.content, 'base64').toString()).toBe(SCRIPT);

    // A commit that changes another tile sends nothing again.
    write(dir, 'widgets/notes/index.html', '<p>notes, again</p>');
    commitAll(dir, env, 'Change the notes');
    write(dir, 'widgets/plug/refresh.mjs', `${SCRIPT}// more\n`, 0o755);
    commitAll(dir, env, 'Change the plug');
    await hub.waitFor(() => user.tileRuns.get('plug')!.digest !== sent.digest, 10_000, 'the changed files');
    expect(user.tileRunUploads).toEqual([{ method: 'PUT', widget: 'plug' }, { method: 'PUT', widget: 'plug' }]);

    write(dir, 'widgets/plug/widget.json', JSON.stringify({ version: 1, title: 'Plug', refresh: MANIFEST.refresh }));
    commitAll(dir, env, 'Run the plug here');
    await hub.waitFor(() => !user.tileRuns.has('plug'), 10_000, 'the files deleted');
    expect(user.tileRunUploads.at(-1)).toEqual({ method: 'DELETE', widget: 'plug' });
  });

  it('again after the hub refused them, because it did not show the tile yet', async () => {
    const hub = new MockHub({ routineTickMs: 0 });
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const user = hub.user('ann');
    user.tileRunsTooEarly = 1;
    const { dir, env, git } = repo();
    commitAll(dir, env, 'Add the plug');
    const runner = new Runner({ dir, git, hub: new HubClient(hub.url, token), log: memoryLogger(), launch: createLauncher(env), timings: { pollMs: 200, retryMinMs: 50, retryMaxMs: 400 } });
    await runner.start();
    cleanups.push(() => runner.stop());
    await hub.waitFor(() => user.tileRunUploads.length === 1, 10_000, 'the refused upload');
    write(dir, 'widgets/notes/index.html', '<p>notes, again</p>');
    commitAll(dir, env, 'Change the notes');
    await hub.waitFor(() => user.tileRuns.has('plug'), 10_000, 'the plug\'s files');
  });
});

describe('bin/board check', () => {
  /** What bin/board check says of widgets/plug/widget.json with the hub out of reach. */
  async function check(manifest: object): Promise<string[]> {
    const { dir } = repo();
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.copyFileSync(path.join(import.meta.dirname, '..', '..', 'workspace-template', 'bin', 'board'), path.join(dir, 'bin/board'));
    fs.chmodSync(path.join(dir, 'bin/board'), 0o755);
    write(dir, 'widgets/plug/widget.json', JSON.stringify(manifest));
    const result = await runBoard(dir, ['check'], { BOARD_HUB_URL: 'http://127.0.0.1:9', BOARD_TOKEN: 'test-token' });
    return result.stdout.split('\n').filter((l) => /\swidgets\/plug\/widget\.json\s/.test(l));
  }

  it('takes named places, never addresses, and no database, project or jobs with runsAt', async () => {
    expect(await check(MANIFEST)).toEqual([]);
    const address = await check({ ...MANIFEST, reaches: [{ name: 'plug', label: 'The plug', address: '192.168.1.2' }] });
    expect(address.join('\n')).toMatch(/error.*the user enters its address/);
    expect((await check({ ...MANIFEST, reaches: [{ name: 'Plug-1', label: 'x' }] })).join('\n')).toMatch(/BOARD_REACH_<NAME>/);
    expect((await check({ ...MANIFEST, jobs: { backfill: { command: './refresh.mjs' } } })).join('\n')).toMatch(/error.*no jobs/);
    expect((await check({ ...MANIFEST, refresh: { ...MANIFEST.refresh, database: true } })).join('\n')).toMatch(/error.*database/);
    expect((await check({ ...MANIFEST, runsAt: 'Home Box' })).join('\n')).toMatch(/error.*"runsAt" must be the name of a connector/);
  });
});
