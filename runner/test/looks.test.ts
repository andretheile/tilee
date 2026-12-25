// Looks of the person's own, `looks/<name>.json`: which of them go to the hub, how the page's word
// writes and removes one, and what an older hub gets, which knows of none.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SNAPSHOT_MAX_LOOK_BYTES, SNAPSHOT_MAX_LOOKS } from '@tilee/rules/snapshot';
import { buildExport } from '../src/export.ts';
import { Git } from '../src/git.ts';
import { HubClient } from '../src/hub.ts';
import { parseLookEdit, putLook, takeOff } from '../src/looks.ts';
import { createLauncher } from '../src/process.ts';
import { Runner } from '../src/runner.ts';
import { buildDraft, buildPublished } from '../src/snapshot.ts';
import { cleanupTmp, commitAll, git, gitEnv, initRepo, memoryLogger, tmpDir, write } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const LOOK = '{ "title": "Old cookbook", "base": "day" }\n';

function setup() {
  const dir = tmpDir();
  const env = gitEnv(tmpDir('home-'));
  initRepo(dir, env);
  write(dir, 'board.json', '{ "version": 1, "title": "Ann", "pinned": [] }\n');
  write(dir, 'theme.json', '{ "version": 1, "style": "day", "look": "cookbook", "mode": "dark" }\n');
  write(dir, 'looks/cookbook.json', LOOK);
  write(dir, 'looks/notes.txt', 'no look');
  commitAll(dir, env, 'Initial board');
  return { dir, env, g: new Git(dir, env) };
}
const read = (dir: string, rel: string) => fs.readFileSync(path.join(dir, rel), 'utf8');
const shown = (dir: string, env: NodeJS.ProcessEnv) => git(dir, env, 'show', '--name-status', '--format=%s', 'HEAD').split('\n').filter(Boolean);
const looksIn = (files: Record<string, string> | undefined) => Object.keys(files ?? {}).filter((p) => p.startsWith('looks/'));

describe('which looks go to the hub', () => {
  it('are in both views and in the archive, twelve at most, none larger than 4 KB and none through a link', async () => {
    const { dir, env, g } = setup();
    expect(looksIn((await buildPublished(g, (await g.head())!)).snapshot.files)).toEqual(['looks/cookbook.json']);
    expect((await buildExport(g)).files.map((f) => f.path)).toEqual(['board.json', 'looks/cookbook.json', 'theme.json']);
    expect((await buildExport(g, undefined, false)).files.map((f) => f.path)).toEqual(['board.json', 'theme.json']);

    write(dir, 'looks/a-large-one.json', ' '.repeat(SNAPSHOT_MAX_LOOK_BYTES + 1));
    fs.symlinkSync('/etc/passwd', path.join(dir, 'looks/linked.json'));
    for (let i = 10; i < 10 + SNAPSHOT_MAX_LOOKS; i++) write(dir, `looks/l${i}.json`, LOOK);
    const draft = await buildDraft(dir, null);
    expect(looksIn(draft.snapshot.files)).toHaveLength(SNAPSHOT_MAX_LOOKS);
    expect(Object.keys(draft.snapshot.files).slice(0, 3)).toEqual(['board.json', 'theme.json', 'looks/cookbook.json']);
    expect(draft.skipped).toEqual([
      { path: 'looks/a-large-one.json', reason: 'larger than a look may be (4097 bytes, at most 4096)' },
      { path: 'looks/l21.json', reason: 'more than 12 looks' },
    ]);
    fs.rmSync(path.join(dir, 'looks'), { recursive: true });
    fs.symlinkSync(env.HOME!, path.join(dir, 'looks'));
    write(env.HOME!, 'cookbook.json', LOOK);
    expect(looksIn((await buildDraft(dir, null)).snapshot.files)).toEqual([]);
  });
});

describe('a look that the page writes or removes', () => {
  it('is checked whole', () => {
    expect(parseLookEdit({ name: 'cookbook', text: null })).toEqual({ name: 'cookbook', text: null });
    for (const wrong of [null, 'cookbook', { name: '../theme', text: null }, { name: 'cookbook' }, { name: 'cookbook', text: 1 }, { name: 'cookbook', text: ' '.repeat(4097) }]) {
      expect(parseLookEdit(wrong), JSON.stringify(wrong)).toHaveProperty('error');
    }
    expect(takeOff('\uFEFF{"style":"day","look":"cookbook","mine":[1]}', 'cookbook')).toBe('{\n  "style": "day",\n  "mine": [1]\n}\n');
    for (const other of ['{"look":"harbour"}', '{}', '[]', '{']) expect(takeOff(other, 'cookbook')).toBeNull();
  });

  it('is one commit of its own, and a board that wears it takes it off in the same one', async () => {
    const { dir, env, g } = setup();
    write(dir, 'board.json', 'somebody is at it');
    const written = await putLook(g, { name: 'harbour', text: LOOK });
    expect(written).toEqual({ ok: true, message: '', commit: git(dir, env, 'rev-parse', 'HEAD') });
    expect(shown(dir, env)).toEqual(['Write looks/harbour.json', 'A\tlooks/harbour.json']);
    // One that nobody wears.
    await putLook(g, { name: 'harbour', text: null });
    expect(shown(dir, env)).toEqual(['Remove looks/harbour.json', 'D\tlooks/harbour.json']);
    await putLook(g, { name: 'cookbook', text: null });
    expect(shown(dir, env)).toEqual(['Remove looks/cookbook.json', 'D\tlooks/cookbook.json', 'M\ttheme.json']);
    expect(JSON.parse(read(dir, 'theme.json'))).toEqual({ version: 1, style: 'day', mode: 'dark' });
    expect(git(dir, env, 'status', '--porcelain')).toBe('M board.json');
    expect(await putLook(g, { name: 'cookbook', text: null })).toEqual({ ok: true, message: '', commit: null });
  });

  it('stays when nobody can tell whether it is worn', async () => {
    const { dir, g } = setup();
    fs.rmSync(path.join(dir, 'theme.json'));
    fs.symlinkSync('/etc/passwd', path.join(dir, 'theme.json'));
    expect(await putLook(g, { name: 'cookbook', text: null })).toMatchObject({ ok: false, messageSaid: { code: 'edit.not_a_file' } });
    expect(read(dir, 'looks/cookbook.json')).toBe(LOOK);
  });
});

describe('looks through the runner and the hub', () => {
  async function running(fetchImpl?: typeof fetch) {
    const { dir, env } = setup();
    const hub = new MockHub({ routineTickMs: 0 });
    await hub.listen();
    cleanups.push(() => hub.close());
    const log = memoryLogger();
    const client = new HubClient(hub.url, hub.issueToken('ann'), fetchImpl);
    const runner = new Runner({ dir, git: new Git(dir, env), hub: client, log, launch: createLauncher(env), timings: { pollMs: 200, retryMinMs: 50, retryMaxMs: 400 } });
    await runner.start();
    cleanups.push(() => runner.stop());
    const user = hub.user('ann');
    await hub.waitFor(() => hub.online('ann') && user.snapshots.draft && user.snapshots.published, 10_000, 'both views');
    return { dir, env, hub, user, client, log };
  }

  it('goes up when its file changes, and is gone at the hub before the page has its answer', async () => {
    const { dir, env, hub, user } = await running();
    expect(looksIn(user.snapshots.published!.files)).toEqual(['looks/cookbook.json']);
    write(dir, 'looks/harbour.json', LOOK);
    await hub.waitFor(() => looksIn(user.snapshots.draft!.files).length === 2, 5000, 'the new look');
    write(dir, 'looks/harbour.json', LOOK.replace('Old', 'New'));
    await hub.waitFor(() => user.snapshots.draft!.files['looks/harbour.json']?.includes('New'), 5000, 'the look as it was changed');
    expect(await hub.sendTrigger('ann', { type: 'board-edit', look: { name: 'cookbook', text: null } } as never).outcome).toMatchObject({ ok: true });
    expect(looksIn(user.snapshots.draft!.files)).toEqual(['looks/harbour.json']);
    expect(user.snapshots.draft!.files['theme.json']).not.toContain('cookbook');
    expect(git(dir, env, 'log', '-1', '--format=%s')).toBe('Remove looks/cookbook.json');
    expect(await hub.sendTrigger('ann', { type: 'board-edit', look: { name: 'a/b', text: null } } as never).outcome).toMatchObject({ ok: false });
  });

  it('stays out of what an older hub gets, which would refuse the whole board because of it', async () => {
    const tried: string[] = [];
    const older: typeof fetch = async (url, init) => {
      if (init?.method === 'PUT' && String(url).includes('/snapshot/')) {
        const has = String(init.body).includes('"looks/');
        tried.push(`${String(url).split('/').at(-1)}${has ? ' with looks' : ''}`);
        if (has) return Response.json({ error: { code: 'invalid_path', message: '"looks/cookbook.json" may not be uploaded' } }, { status: 400 });
      }
      return fetch(url, init);
    };
    const { dir, hub, user, client } = await running(older);
    expect(looksIn(user.snapshots.draft!.files)).toEqual([]);
    expect(client.takesLooks).toBe(false);
    const before = tried.length;
    write(dir, 'board.json', '{ "version": 1, "title": "Ann too", "pinned": [] }\n');
    await hub.waitFor(() => user.snapshots.draft!.files['board.json']!.includes('Ann too'), 5000, 'the change');
    // It is not tried again until the next connection.
    expect(tried.slice(before)).toEqual(['draft']);
  });
});
