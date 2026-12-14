// Updating a taken tile, in real temporary git repositories: the check reads the tile's facts and
// writes nothing; the update replaces only the taken files in one commit, keeps every other file of
// the folder and the board, saves uncommitted work first, and refuses a tile whose taken files are not
// the ones shown or whose record names another source.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { takenHash, tileFacts } from '@tilee/rules/taken';
import { Git } from '../src/git.ts';
import { HubClient } from '../src/hub.ts';
import { createLauncher } from '../src/process.ts';
import { Runner } from '../src/runner.ts';
import { checkTile, parseUpdate, parseUpdateCheck, updateEntry, UPDATE_SAVE_MESSAGE, type UpdateRequest } from '../src/take.ts';
import { cleanupTmp, commitAll, git, gitEnv, initRepo, memoryLogger, tmpDir, write } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const ENTRY = 'le_aaaaaaaaaaaa';
const BOARD = { version: 1, title: 'Ann', pinned: [{ widget: 'tally', x: 2, y: 1, w: 3, h: 2 }] };

/** The taken files of a version, widget.json with its record. */
function version(n: number, extra: Record<string, string> = {}): { path: string; content: string }[] {
  const plain = [
    { path: 'index.html', content: `<!doctype html><p>tally ${n}</p>` },
    { path: 'widget.json', content: `${JSON.stringify({ version: 1, title: 'Tally' }, null, 2)}\n` },
    ...Object.entries(extra).map(([p, content]) => ({ path: p, content })),
  ];
  const hash = takenHash(plain);
  const manifest = { version: 1, title: 'Tally', from: { entry: ENTRY, version: n, by: 'Alice Example', hash } };
  return plain.map((f) => (f.path === 'widget.json' ? { ...f, content: `${JSON.stringify(manifest, null, 2)}\n` } : f));
}

function setup() {
  const dir = tmpDir();
  const env = gitEnv(tmpDir('home-'));
  initRepo(dir, env);
  write(dir, 'board.json', `${JSON.stringify(BOARD, null, 2)}\n`);
  for (const f of version(1, { 'refresh.mjs': '#!/usr/bin/env node\nconsole.log(1)\n' })) write(dir, `widgets/tally/${f.path}`, f.content);
  write(dir, 'widgets/tally/notes.md', 'my own notes');
  commitAll(dir, env, 'Take tally');
  return { dir, env, g: new Git(dir, env) };
}

const request = (change: Partial<UpdateRequest> = {}): UpdateRequest => ({
  widget: 'tally',
  entry: ENTRY,
  version: 2,
  base: takenHash(version(1, { 'refresh.mjs': '#!/usr/bin/env node\nconsole.log(1)\n' })),
  project: null,
  files: version(2, { 'job.mjs': '#!/usr/bin/env node\n' }).map((f) => ({ ...f, executable: f.path === 'job.mjs' })),
  ...change,
});

const read = (dir: string, rel: string) => fs.readFileSync(path.join(dir, rel), 'utf8');

describe('the triggers', () => {
  it('a check and an update are read whole; a fault is refused', () => {
    expect(parseUpdateCheck({ widget: 'tally', entry: ENTRY })).toEqual({ widget: 'tally', entry: ENTRY });
    expect(parseUpdateCheck({ widget: '../x', entry: ENTRY })).toHaveProperty('error');
    expect(parseUpdateCheck({ widget: 'tally', entry: 'nothing' })).toHaveProperty('error');
    const files = version(2);
    const good = { widget: 'tally', entry: ENTRY, version: 2, base: 'a'.repeat(64), files };
    expect(parseUpdate(good)).toMatchObject({ widget: 'tally', entry: ENTRY, version: 2, base: 'a'.repeat(64), project: null });
    expect(parseUpdate({ ...good, base: 'nope' })).toHaveProperty('error');
    expect(parseUpdate({ ...good, version: 0 })).toHaveProperty('error');
    expect(parseUpdate({ ...good, files: [...files, { path: 'notes.md', content: 'x' }] })).toHaveProperty('error');
  });
});

describe('the check', () => {
  it('answers the tile\'s facts as it is in the folder, and writes nothing', async () => {
    const { dir, env, g } = setup();
    const head = git(dir, env, 'rev-parse', 'HEAD').trim();
    write(dir, 'widgets/tally/index.html', '<p>changed by hand</p>');
    const checked = await checkTile(g, { widget: 'tally', entry: ENTRY });
    expect(checked.ok).toBe(true);
    const now = version(1, { 'refresh.mjs': '#!/usr/bin/env node\nconsole.log(1)\n' }).map((f) => (f.path === 'index.html' ? { ...f, content: '<p>changed by hand</p>' } : f));
    expect(checked.tile).toEqual(tileFacts(now));
    expect(checked.tile!.hash).not.toBe(request().base);
    expect(git(dir, env, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(git(dir, env, 'status', '--porcelain').trim()).toBe('M widgets/tally/index.html');
    expect((await checkTile(g, { widget: 'tally', entry: 'le_bbbbbbbbbbbb' })).messageSaid?.code).toBe('update.no_source');
    expect((await checkTile(g, { widget: 'nothing', entry: ENTRY })).messageSaid?.code).toBe('update.no_tile');
  });
});

describe('the update', () => {
  it('replaces the taken files in one commit and keeps the rest of the folder and the board', async () => {
    const { dir, env, g } = setup();
    const before = git(dir, env, 'rev-parse', 'HEAD').trim();
    const done = await updateEntry(g, request());
    expect(done).toMatchObject({ ok: true, widget: 'tally' });
    expect(git(dir, env, 'rev-parse', 'HEAD~1').trim()).toBe(before);
    expect(git(dir, env, 'log', '-1', '--format=%s').trim()).toBe('Update widgets/tally/ from the library to version 2');
    expect(git(dir, env, 'diff', '--no-renames', '--name-status', 'HEAD~1', 'HEAD').trim().split('\n').sort()).toEqual(['A\twidgets/tally/job.mjs', 'D\twidgets/tally/refresh.mjs', 'M\twidgets/tally/index.html', 'M\twidgets/tally/widget.json']);
    expect(read(dir, 'widgets/tally/index.html')).toBe('<!doctype html><p>tally 2</p>');
    expect(read(dir, 'widgets/tally/notes.md')).toBe('my own notes');
    expect(JSON.parse(read(dir, 'board.json'))).toEqual(BOARD);
    expect(fs.statSync(path.join(dir, 'widgets/tally/job.mjs')).mode & 0o111).not.toBe(0);
    expect(git(dir, env, 'status', '--porcelain').trim()).toBe('');
  });

  it('saves uncommitted work first; a tile changed since the dialog, or of another source, is left as it is', async () => {
    const { dir, env, g } = setup();
    write(dir, 'widgets/tally/index.html', '<p>changed by hand</p>');
    const changed = await updateEntry(g, request());
    expect(changed).toMatchObject({ ok: false, messageSaid: { code: 'update.changed' } });
    expect(git(dir, env, 'log', '-1', '--format=%s').trim()).toBe(UPDATE_SAVE_MESSAGE);
    expect(read(dir, 'widgets/tally/index.html')).toBe('<p>changed by hand</p>');
    // The dialog showed the changed tile: its hash is the base, and the update replaces the change.
    const facts = (await checkTile(g, { widget: 'tally', entry: ENTRY })).tile!;
    expect(await updateEntry(g, request({ base: facts.hash }))).toMatchObject({ ok: true });
    expect(read(dir, 'widgets/tally/index.html')).toBe('<!doctype html><p>tally 2</p>');
    // The hand's change is in the history.
    expect(git(dir, env, 'show', `HEAD~1:widgets/tally/index.html`)).toBe('<p>changed by hand</p>');
    expect(await updateEntry(g, request({ entry: 'le_bbbbbbbbbbbb', base: takenHash(version(2, { 'job.mjs': '#!/usr/bin/env node\n' })) }))).toMatchObject({ ok: false, messageSaid: { code: 'update.no_source' } });
    expect(await updateEntry(g, request({ widget: 'nothing' }))).toMatchObject({ ok: false, messageSaid: { code: 'update.no_tile' } });
  });
});

describe('an update through the runner and the hub', () => {
  it('answers the check with the facts, then writes the update and uploads the draft', async () => {
    const { dir, env } = setup();
    const hub = new MockHub({ routineTickMs: 0 });
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('ann');
    const runner = new Runner({ dir, git: new Git(dir, env), hub: new HubClient(hub.url, token), log: memoryLogger(), launch: createLauncher(env), timings: { pollMs: 200, retryMinMs: 50, retryMaxMs: 400 } });
    await runner.start();
    cleanups.push(() => runner.stop());
    const user = hub.user('ann');
    await hub.waitFor(() => hub.online('ann') && user.snapshots.published, 10_000, 'runner ready');
    const checked = await hub.sendTrigger('ann', { type: 'library-update-check', widget: 'tally', entry: ENTRY } as never).outcome;
    expect(checked).toMatchObject({ ok: true, tile: { hash: request().base } });
    const { widget, entry, version: v, base } = request();
    // The hub sends only what parses as a take: a script that widget.json names.
    const outcome = await hub.sendTrigger('ann', { type: 'library-update', widget, entry, version: v, base, files: version(2) } as never).outcome;
    expect(outcome.ok, outcome.message).toBe(true);
    expect(user.snapshots.draft?.files['widgets/tally/index.html']).toBe('<!doctype html><p>tally 2</p>');
    expect(git(dir, env, 'log', '-1', '--format=%s').trim()).toBe('Update widgets/tally/ from the library to version 2');
  });
});
