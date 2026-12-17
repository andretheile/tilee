// Taking one's tiles along, on the hub: the archive of a board in a workspace (made by the real
// runner's code from a real git repository) and of a board the hub keeps, opened and compared file by
// file; no secret and nothing of another person in it, looked for by content; a tile the person shares
// in it, with its data; the workspace not reachable; the refusals; the bounds; a page account's.

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import * as runnerExport from '../../runner/src/export.ts';
import { Git } from '../../runner/src/git.ts';
import { containsValue } from '../../runner/src/secrets.ts';
import {
  EXPORT_FILE_MAX_BYTES,
  EXPORT_FILES_MAX,
  EXPORT_FILES_MAX_BYTES,
  EXPORT_HEADER_MAX_BYTES,
  EXPORT_LEFT_MAX,
  EXPORT_MIN_RATE,
  EXPORT_PATH_MAX,
  EXPORT_TOTAL_RATE,
  EXPORTS_PER_HOUR,
  exportPathProblem,
  exportUploadBody,
  unpackableNames,
} from '../src/export.ts';
import { createHub } from '../src/hub.ts';
import { uploadTimeout } from '../src/http.ts';
import { runTokenMay } from '@tilee/rules/run-paths';
import { boardCameToHub } from '../src/hub-board.ts';
import { readZip } from '../src/zip.ts';
import { freePort, removeTempDirs, serverConfig, tempDir, waitFor } from './helpers.ts';
import { createWorld, type World } from './world.ts';

let world: World | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

const server = (w: World) => w.hub.context.server!;
/** Made-up values: a tile's key, an agent's sign-in, a workspace token, and what only Bob has. */
const KEY = 'sk-made-up-4f9a2c7e81b3d605';
const LOGIN = 'made-up-agent-login-5d1e9b77';
const TOKEN = 'bw_madeUpTokenForTheTestsOnly0000000000000000';
const BOB_PAGE = 'BOB-PAGE-7f3a0c';
const BOB_DATA = 'BOB-DATA-91c2e4';
const NOTE = 'ASSISTANT-NOTE-33d8';

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const day = () => new Date().toISOString().slice(0, 10);

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: dir, env: gitEnv(dir), encoding: 'utf8' }).trim();
}
function gitEnv(dir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: path.join(dir, '..', 'home'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(dir, '..', 'home', '.gitconfig') };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) delete env[key];
  return env;
}
function write(dir: string, rel: string, text: string, mode?: number): void {
  const file = path.join(dir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (mode !== undefined) fs.chmodSync(file, mode);
}

const BOARD = {
  version: 1,
  title: 'Alice',
  pinned: [
    { folder: 'notes', groupTitle: 'Notes', cover: 'notes', x: 0, y: 0, w: 6, h: 4, subTiles: [{ widget: 'notes', x: 0, y: 0, w: 6, h: 4 }, { widget: 'chart', x: 0, y: 4, w: 6, h: 4 }] },
    { widget: 'keys', x: 6, y: 0, w: 3, h: 3 },
    { widget: '@bob/diary', x: 9, y: 0, w: 3, h: 3 },
  ],
};
const THEME = { version: 1, mode: 'dark', style: 'atelier' };
const page = (title: string) => `<!doctype html><html><body><h1>${title}</h1></body></html>`;

/**
 * Alice's workspace: a repository with her board, three tiles (one in a folder, one with a key that a
 * file of it holds), files that are not tiles, files whose names start with a dot, a link to an
 * agent's sign-in, and a change that is not committed.
 */
async function aliceRepo(): Promise<{ dir: string; git: Git; files: Record<string, { text: string; exec?: boolean }> }> {
  const root = await tempDir('export-repo-');
  const dir = path.join(root, 'workspace');
  const home = path.join(root, 'home');
  fs.mkdirSync(dir);
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  // An agent's sign-in lives in its home, outside the repository.
  fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), JSON.stringify({ token: LOGIN }));
  git(dir, 'init', '--quiet', '--initial-branch=main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.invalid');
  const files: Record<string, { text: string; exec?: boolean }> = {
    'board.json': { text: json(BOARD) },
    'theme.json': { text: json(THEME) },
    'widgets/notes/index.html': { text: page('Notes') },
    'widgets/notes/widget.json': { text: json({ title: 'Notes', size: { w: 6, h: 4 }, refresh: { command: './refresh.mjs', every: '30m' } }) },
    'widgets/notes/refresh.mjs': { text: '#!/usr/bin/env node\nconsole.log("refresh")\n', exec: true },
    'widgets/notes/requirements.txt': { text: 'requests==2.32.3\n' },
    'widgets/notes/lib/helper.py': { text: 'def helper():\n    return 1\n' },
    'widgets/notes/Straße und Café.md': { text: 'Notizen\n' },
    'widgets/chart/index.html': { text: page('Chart') },
    'widgets/chart/widget.json': { text: json({ title: 'Chart', size: { w: 6, h: 4 } }) },
    'widgets/keys/index.html': { text: page('Keys') },
    'widgets/keys/widget.json': { text: json({ title: 'Keys', size: { w: 3, h: 3 }, refresh: { command: './refresh.mjs', every: '1h', secrets: ['API_KEY'] } }) },
    'widgets/keys/refresh.mjs': { text: '#!/usr/bin/env node\nconsole.log(process.env.API_KEY ? "has a key" : "no key")\n', exec: true },
  };
  for (const [rel, file] of Object.entries(files)) write(dir, rel, file.text, file.exec ? 0o755 : 0o644);
  // Not tiles: the assistant's notes, the guides, a site, a file beside the tiles' folders.
  write(dir, 'AGENTS.md', '# Rules for the builder\n');
  write(dir, 'notes/assistant.md', `${NOTE}\n`);
  write(dir, 'sites/blog/index.html', page('Blog'));
  write(dir, 'widgets/README.md', 'not a tile\n');
  // Names that start with a dot, anywhere: never in the archive.
  write(dir, '.env', `API_KEY=${KEY}\n`);
  write(dir, '.board/config.json', JSON.stringify({ token: TOKEN }));
  write(dir, 'widgets/notes/.env', `API_KEY=${KEY}\n`);
  write(dir, 'widgets/notes/.cache/state.json', '{}');
  // A file of a tile that holds the key: left out and named.
  write(dir, 'widgets/keys/config.txt', `key=${KEY}\n`);
  // A link to the agent's sign-in, which an agent could commit: never followed.
  fs.symlinkSync(path.join(home, '.claude', '.credentials.json'), path.join(dir, 'widgets', 'notes', 'login.json'));
  git(dir, 'add', '--all');
  git(dir, 'commit', '--quiet', '-m', 'The board');
  // Not committed: not in the archive, which is of the newest commit.
  write(dir, 'widgets/notes/draft-only.txt', 'not committed\n');
  return { dir, git: new Git(dir, gitEnv(dir)), files };
}

/** The snapshot files a runner would upload of `files` (only the paths a snapshot holds). */
function snapshotOf(files: Record<string, { text: string }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [rel, file] of Object.entries(files)) if (/^(board|theme)\.json$|^widgets\/[^/]+\/(index\.html|widget\.json)$/.test(rel)) out[rel] = file.text;
  return out;
}

async function upload(w: World, handle: string, files: Record<string, string>): Promise<void> {
  for (const kind of ['draft', 'published'] as const) {
    const res = await w.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } });
    expect(res.status, res.text).toBe(200);
  }
}

async function shareWith(w: World, owner: string, widget: string, person: string): Promise<void> {
  const list = await w.api<{ id: string }>('POST', '/api/lists', { as: owner, body: { name: `For ${person}` } });
  expect(list.status, list.text).toBe(201);
  expect((await w.api('PUT', `/api/lists/${list.body.id}/members/${person}`, { as: owner })).status).toBeLessThan(300);
  const shared = await w.api('PUT', `/api/shares/${widget}`, { as: owner, body: { lists: [{ id: list.body.id, access: 'view' }], instance: false } });
  expect(shared.status, shared.text).toBe(200);
}

/** Bob's tile, shared with Alice and on her board. */
async function bobShares(w: World): Promise<void> {
  w.addUser('bob');
  await upload(w, 'bob', {
    'board.json': json({ version: 1, title: 'Bob', pinned: [{ widget: 'diary', x: 0, y: 0, w: 3, h: 3 }] }),
    'theme.json': json(THEME),
    'widgets/diary/index.html': page(BOB_PAGE),
    'widgets/diary/widget.json': json({ title: 'Diary', size: { w: 3, h: 3 } }),
  });
  w.hub.context.store.set('bob', 'diary', JSON.stringify({ text: BOB_DATA }));
  await shareWith(w, 'bob', 'diary', 'alice');
}

/** Asks for the archive as the page does, and answers the runner's trigger with `body(id)`. */
async function exportThroughRunner(w: World, handle: string, body: (id: string) => Promise<Buffer> | Buffer, as = handle): Promise<{ res: Response; put: Response }> {
  const stream = await w.runner(handle);
  const asked = w.request('POST', '/api/me/export', { as, body: {} });
  const trigger = await stream.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'export', 8000);
  const id = (trigger.data as { id: string }).id;
  const put = await w.request('PUT', `/api/workspace/export/${id}`, { token: handle, raw: await body(id), headers: { 'content-type': 'application/octet-stream' } });
  const res = await asked;
  stream.close();
  return { res, put };
}

async function entriesOf(res: Response): Promise<Map<string, { text: string; bytes: Uint8Array; mode: number }>> {
  const zip = new Uint8Array(await res.arrayBuffer());
  return new Map(readZip(zip).map((f) => [f.path, { text: Buffer.from(f.bytes).toString('utf8'), bytes: f.bytes, mode: f.mode }]));
}

/** None of these is anywhere in the archive, in any file, under any name. */
function expectNoneOf(entries: Map<string, { text: string }>, values: readonly string[]): void {
  for (const [name, entry] of entries) {
    for (const value of values) {
      expect(entry.text.includes(value), `${value} in ${name}`).toBe(false);
      expect(name.includes(value)).toBe(false);
    }
  }
}

describe('the archive', () => {
  it('a board in a workspace: the real runner reads its files at the newest commit; with each tile’s data, the tile the person shares, and nothing secret or of another person', async () => {
    world = await createWorld();
    const w = world;
    w.addUser('alice');
    await bobShares(w);
    const repo = await aliceRepo();
    await upload(w, 'alice', snapshotOf(repo.files));
    // A tile Alice shares is hers: it is in the archive, with its data.
    await shareWith(w, 'alice', 'notes', 'bob');
    const store = w.hub.context.store;
    store.set('alice', 'notes', JSON.stringify({ items: ['milk', 'bread'] }));
    store.set('alice', 'chart', JSON.stringify({ points: [1, 2, 3] }));
    store.set('alice', 'keys', JSON.stringify({ status: 'ok' }));
    // Data of a tile that left the board, which the hub still keeps for a while: not a tile of the archive.
    store.set('alice', 'gone', JSON.stringify({ old: true }));

    const guard = (text: string) => containsValue(text, [{ name: 'API_KEY', value: KEY }]);
    const { res, put } = await exportThroughRunner(w, 'alice', async () => runnerExport.exportBody(await runnerExport.buildExport(repo.git, guard)));
    expect(put.status).toBe(200);
    expect(res.status).toBe(200);
    const top = `alice-tiles-${day()}`;
    // A download a browser saves and never shows, kept by nobody, named after the handle and the day.
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${top}.zip"`);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-encoding')).toBeNull();
    expect(res.headers.get('x-export-from')).toBe('workspace');
    expect(res.headers.get('x-export-left')).toBe('2');

    const entries = await entriesOf(res);
    const committed = Object.keys(repo.files).filter((rel) => rel !== 'widgets/keys/config.txt');
    expect([...entries.keys()].sort()).toEqual(
      [`${top}/README.txt`, ...committed.map((rel) => `${top}/${rel}`), `${top}/data/notes.json`, `${top}/data/chart.json`, `${top}/data/keys.json`].sort(),
    );
    // File by file, as committed, a script with the mode that lets it run.
    for (const rel of committed) {
      const entry = entries.get(`${top}/${rel}`)!;
      expect(entry.text, rel).toBe(repo.files[rel]!.text);
      expect(entry.mode, rel).toBe(repo.files[rel]!.exec ? 0o100755 : 0o100644);
    }
    expect(JSON.parse(entries.get(`${top}/data/notes.json`)!.text)).toEqual({ items: ['milk', 'bread'] });
    expect(JSON.parse(entries.get(`${top}/data/chart.json`)!.text)).toEqual({ points: [1, 2, 3] });
    // By content: no key, no sign-in, no token, nothing of Bob's, not the assistant's notes.
    expectNoneOf(entries, [KEY, LOGIN, TOKEN, BOB_PAGE, BOB_DATA, NOTE, 'not committed']);
    // The text in both languages, with what was left out and why.
    const readme = entries.get(`${top}/README.txt`)!.text;
    expect(readme).toContain('To put a tile into another board');
    expect(readme).toContain('Um eine Kachel in ein anderes Board zu bringen');
    expect(readme).toContain('bin/board data set <name> data/<name>.json');
    expect(readme).toContain('The data of a tile you share with others holds what they wrote into it too.');
    expect(readme).toContain('Die Daten einer Kachel, die du mit anderen teilst, enthalten auch, was diese hineingeschrieben haben.');
    expect(readme).toContain('widgets/keys/config.txt: it holds the value of a secret');
    expect(readme).toContain('widgets/keys/config.txt: sie enthält den Wert eines Secrets');
    expect(readme).toContain('widgets/notes/login.json: it is a link or another repository, not a file');
    // Bob's own archive: his tile is his, never Alice's.
    const bobs = await w.request('POST', '/api/me/export', { as: 'bob', body: { from: 'hub' } });
    expect(bobs.status).toBe(200);
    const bobEntries = await entriesOf(bobs);
    expect(bobEntries.get(`bob-tiles-${day()}/widgets/diary/index.html`)?.text).toContain(BOB_PAGE);
    expect(bobEntries.get(`bob-tiles-${day()}/data/diary.json`)?.text).toContain(BOB_DATA);
    expectNoneOf(bobEntries, [KEY, 'milk']);
  });

  it('a board the hub keeps: its files and its data, compared file by file; a tile in a folder is a tile', async () => {
    world = await createWorld();
    const w = world;
    w.addUser('carol');
    const files = {
      'board.json': json({ version: 1, title: 'Carol', pinned: [{ folder: 'plan', cover: 'plan', x: 0, y: 0, w: 6, h: 4, subTiles: [{ widget: 'plan', x: 0, y: 0, w: 6, h: 4 }, { widget: 'pace', x: 0, y: 4, w: 6, h: 4 }] }] }),
      'theme.json': json(THEME),
      'widgets/plan/index.html': page('Plan'),
      'widgets/plan/widget.json': json({ title: 'Plan', size: { w: 6, h: 4 } }),
      'widgets/pace/index.html': page('Pace'),
      'widgets/pace/widget.json': json({ title: 'Pace', size: { w: 6, h: 4 } }),
    };
    await upload(w, 'carol', files);
    // The workspace goes, and the board comes to the hub, which keeps it from then on.
    server(w).accounts.revokeWorkspaceToken('carol');
    await boardCameToHub(w.hub.context, 'carol', server(w).accounts.moveWorkspace('carol', 'hub'));
    w.hub.context.store.set('carol', 'pace', JSON.stringify({ km: 5 }));
    const res = await w.request('POST', '/api/me/export', { as: 'carol', body: {} });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-export-from')).toBe('hub');
    expect(res.headers.get('x-export-left')).toBe('0');
    const top = `carol-tiles-${day()}`;
    const entries = await entriesOf(res);
    expect([...entries.keys()].sort()).toEqual([`${top}/README.txt`, ...Object.keys(files).map((rel) => `${top}/${rel}`), `${top}/data/pace.json`].sort());
    for (const [rel, text] of Object.entries(files)) expect(entries.get(`${top}/${rel}`)!.text, rel).toBe(text);
    expect(entries.get(`${top}/data/pace.json`)!.text).toBe(JSON.stringify({ km: 5 }));
    expect(entries.get(`${top}/README.txt`)!.text).not.toContain('could not be reached');
  });

  it('the workspace not reachable: offline, a failure; then what the hub holds, saying what is missing', async () => {
    world = await createWorld({ config: {} });
    const w = world;
    w.addUser('dave');
    const repo = await aliceRepo();
    await upload(w, 'dave', snapshotOf(repo.files));
    w.hub.context.store.set('dave', 'notes', JSON.stringify({ items: [1] }));
    const ask = () => w.api('POST', '/api/me/export', { as: 'dave', body: {} });

    // No runner connected: refused at once, and not counted.
    for (let i = 0; i < EXPORTS_PER_HOUR + 1; i++) expect((await ask()).body).toMatchObject({ error: { code: 'workspace_unreachable' }, reason: 'offline' });

    // A runner that cannot read its files says why.
    const failed = await exportThroughRunner(w, 'dave', () => runnerExport.exportFailedBody('git cat-file failed (exit 128)'));
    expect(failed.put.status).toBe(200);
    expect(failed.res.status).toBe(409);
    expect(await failed.res.json()).toMatchObject({ error: { code: 'workspace_unreachable', message: 'the workspace could not give its files: git cat-file failed (exit 128)' }, reason: 'failed' });
    // The runner was asked: that counts toward the hour; offline did not.
    expect(server(w).tileExports.perHour.holds('dave')).toBe(true);

    // What the hub holds instead: each tile's page and widget.json, and what is missing.
    const res = await w.request('POST', '/api/me/export', { as: 'dave', body: { from: 'hub' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-export-from')).toBe('hub');
    const top = `dave-tiles-${day()}`;
    const entries = await entriesOf(res);
    expect([...entries.keys()].sort()).toEqual([`${top}/README.txt`, ...Object.keys(snapshotOf(repo.files)).map((rel) => `${top}/${rel}`), `${top}/data/notes.json`].sort());
    const readme = entries.get(`${top}/README.txt`)!.text;
    expect(readme).toContain('because your workspace could not be reached');
    expect(readme).toContain('Tiles whose widget.json names a script: keys, notes.');
    expect(readme).toContain('weil dein Arbeitsbereich nicht erreichbar war');
  });

  it('a runner that does not answer in time', async () => {
    world = await createWorld();
    const w = world;
    w.addUser('erin');
    const stream = await w.runner('erin');
    const { EXPORT_WAIT_MS } = await import('../src/export.ts');
    expect(EXPORT_WAIT_MS).toBe(60_000);
    // The wait is the hub's; a shorter one for the test.
    const exports = server(w).tileExports;
    const asked = exports.ask('erin', (id) => server(w).triggers.push('erin', { type: 'export', id }), 50);
    expect(await asked).toBe('timeout');
    // What arrives after it is nobody's: refused before its body is read.
    const trigger = await stream.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'export');
    const late = await w.api('PUT', `/api/workspace/export/${(trigger.data as { id: string }).id}`, { token: 'erin', raw: runnerExport.exportFailedBody('late') });
    expect(late.status).toBe(404);
    expect(late.body.error.code).toBe('unknown_export');
  });
});

describe('whose, and the refusals', () => {
  it('a session with the page’s Origin only: never a workspace’s token, a run’s token, nobody, or another Origin', async () => {
    world = await createWorld();
    const w = world;
    w.addUser('alice');
    await upload(w, 'alice', { 'board.json': json({ version: 1, pinned: [] }), 'theme.json': json(THEME) });
    expect((await w.api('POST', '/api/me/export', { token: 'alice', body: {} })).status).toBe(403);
    // A run's token reaches neither path, in any kind of run (auth.ts).
    for (const mode of ['assistant', 'builder'] as const) {
      expect(runTokenMay(mode, 'POST', '/api/me/export')).toBe(false);
      expect(runTokenMay(mode, 'PUT', '/api/workspace/export/00000000-0000-0000-0000-000000000000')).toBe(false);
    }
    expect((await w.api('POST', '/api/me/export', { body: {} })).status).toBe(401);
    expect((await w.api('POST', '/api/me/export', { as: 'alice', body: {}, noOrigin: true })).body.error.code).toBe('forbidden_origin');
    expect((await w.api('POST', '/api/me/export', { as: 'alice', body: {}, headers: { origin: 'https://elsewhere.example' } })).body.error.code).toBe('forbidden_origin');
    expect((await w.api('GET', '/api/me/export', { as: 'alice' })).status).toBe(404);
    expect((await w.api('POST', '/api/me/export', { as: 'alice', body: { from: 'workspace' } })).body.error.code).toBe('invalid_body');
    // The runner's path is the runner's: a session is refused there.
    expect((await w.api('PUT', '/api/workspace/export/00000000-0000-0000-0000-000000000000', { as: 'alice', raw: 'x' })).status).toBe(403);
  });

  it('a page account’s board while the session acts for it, named after its handle', async () => {
    world = await createWorld();
    const w = world;
    w.addUser('alice');
    await upload(w, 'alice', { 'board.json': json({ version: 1, pinned: [] }), 'theme.json': json(THEME), 'widgets/mine/index.html': page('ALICE-OWN'), 'widgets/mine/widget.json': json({ title: 'Mine' }) });
    const made = await w.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'projectx', name: 'Project X' } });
    expect(made.status, made.text).toBeLessThan(300);
    await upload(w, 'projectx', { 'board.json': json({ version: 1, pinned: [{ widget: 'club', x: 0, y: 0, w: 3, h: 3 }] }), 'theme.json': json(THEME), 'widgets/club/index.html': page('CLUB-PAGE'), 'widgets/club/widget.json': json({ title: 'Club' }) });
    expect((await w.api('POST', '/api/session/act-as', { as: 'alice', body: { handle: 'projectx' } })).status).toBe(200);
    const { res } = await exportThroughRunner(w, 'projectx', () =>
      exportUploadBody({ commit: 'abc1234', files: [{ path: 'widgets/club/index.html', bytes: Buffer.from(page('CLUB-PAGE')) }, { path: 'widgets/club/widget.json', bytes: Buffer.from(json({ title: 'Club' })) }] }), 'alice');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="projectx-tiles-${day()}.zip"`);
    const entries = await entriesOf(res);
    expect(entries.get(`projectx-tiles-${day()}/widgets/club/index.html`)?.text).toContain('CLUB-PAGE');
    expectNoneOf(entries, ['ALICE-OWN']);
  });

  it('six an hour for one person, one at a time for an account; a wait for a runner holds no place of the hub’s', async () => {
    world = await createWorld();
    const w = world;
    for (const handle of ['alice', 'bob', 'carol']) {
      w.addUser(handle);
      await upload(w, handle, { 'board.json': json({ version: 1, pinned: [] }), 'theme.json': json(THEME) });
    }
    // One at a time for an account: a second while the first waits for the runner is busy, and not counted.
    const alice = await w.runner('alice');
    const bob = await w.runner('bob');
    const first = w.request('POST', '/api/me/export', { as: 'alice', body: {} });
    await alice.waitFor((e) => e.event === 'trigger');
    const again = await w.request('POST', '/api/me/export', { as: 'alice', body: {} });
    expect(again.status).toBe(503);
    expect(again.headers.get('retry-after')).toBe('10');
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe('busy');
    // Two accounts waiting for their runners keep nobody else from downloading.
    const second = w.request('POST', '/api/me/export', { as: 'bob', body: {} });
    const bobTrigger = await bob.waitFor((e) => e.event === 'trigger');
    const third = await w.request('POST', '/api/me/export', { as: 'carol', body: { from: 'hub' } });
    expect(third.status).toBe(200);
    await third.arrayBuffer();
    await w.request('PUT', `/api/workspace/export/${(bobTrigger.data as { id: string }).id}`, { token: 'bob', raw: exportUploadBody({ commit: null, files: [] }) });
    const bobs = await second;
    expect(bobs.status).toBe(200);
    // The account's place is held until the archive is sent whole.
    expect(server(w).tileExports.making).toBe(2);
    await bobs.arrayBuffer();
    expect(server(w).tileExports.making).toBe(1);
    const aliceTrigger = alice.events.find((e) => e.event === 'trigger')!;
    await w.request('PUT', `/api/workspace/export/${(aliceTrigger.data as { id: string }).id}`, { token: 'alice', raw: exportUploadBody({ commit: null, files: [] }) });
    const alices = await first;
    expect(alices.status).toBe(200);
    await alices.arrayBuffer();
    // Six an hour, counted when the work begins: carol has had one.
    for (let i = 1; i < EXPORTS_PER_HOUR; i++) {
      const res = await w.request('POST', '/api/me/export', { as: 'carol', body: { from: 'hub' } });
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
    const seventh = await w.api('POST', '/api/me/export', { as: 'carol', body: { from: 'hub' } });
    expect(seventh.status).toBe(429);
    expect(seventh.body.error.code).toBe('too_many_exports');
    expect(Number((await w.request('POST', '/api/me/export', { as: 'carol', body: {} })).headers.get('retry-after'))).toBeGreaterThan(3000);
    expect(server(w).tileExports.making).toBe(0);
    expect(server(w).tileExports.heldBytes).toBe(0);
  });
});

describe('nobody keeps the others from downloading', () => {
  const board = { 'board.json': json({ version: 1, pinned: [{ widget: 'notes', x: 0, y: 0, w: 3, h: 3 }] }), 'theme.json': json(THEME), 'widgets/notes/index.html': page('NOTES') };
  async function people(w: World, ...handles: string[]): Promise<void> {
    for (const handle of handles) {
      w.addUser(handle);
      await upload(w, handle, board);
    }
  }
  /** Carol's download, read whole: what everyone else must still get. */
  async function carolGets(w: World): Promise<void> {
    const res = await w.request('POST', '/api/me/export', { as: 'carol', body: { from: 'hub' } });
    expect(res.status).toBe(200);
    const entries = await entriesOf(res);
    expect(entries.get(`carol-tiles-${day()}/widgets/notes/index.html`)?.text).toContain('NOTES');
  }

  it('runners that never answer hold only their own accounts’ places, and each wait counts toward the hour', async () => {
    world = await createWorld({ exportBounds: { waitMs: 150 } });
    const w = world;
    await people(w, 'mallory', 'mona', 'carol');
    const runners = [await w.runner('mallory'), await w.runner('mona')];
    for (let round = 0; round < EXPORTS_PER_HOUR; round++) {
      const waits = ['mallory', 'mona'].map((handle) => w.api('POST', '/api/me/export', { as: handle, body: {} }));
      await waitFor(() => (server(w).tileExports.making === 2 ? true : undefined));
      // While both wait: carol's download goes through, whole.
      await carolGets(w);
      for (const wait of await Promise.all(waits)) expect(wait.body).toMatchObject({ error: { code: 'workspace_unreachable' }, reason: 'timeout' });
    }
    // Six waits that came to nothing: the hour is used up.
    for (const handle of ['mallory', 'mona']) expect((await w.api('POST', '/api/me/export', { as: handle, body: {} })).body.error.code).toBe('too_many_exports');
    for (const r of runners) r.close();
  });

  it('downloads nobody reads hold bytes, not the hub’s places, and are cut when they are read too slowly', async () => {
    world = await createWorld({ exportBounds: { graceMs: 200, checkMs: 20, minRate: 10 * 1024 * 1024 } });
    const w = world;
    await people(w, 'mallory', 'mona', 'carol');
    const unread = [await w.request('POST', '/api/me/export', { as: 'mallory', body: { from: 'hub' } }), await w.request('POST', '/api/me/export', { as: 'mona', body: { from: 'hub' } })];
    expect(unread.map((r) => r.status)).toEqual([200, 200]);
    expect(server(w).tileExports.heldBytes).toBeGreaterThan(0);
    await carolGets(w);
    // Read slower than the least rate (here: not at all): cut, and what they held given back.
    await waitFor(() => (server(w).tileExports.making === 0 ? true : undefined), 4000);
    expect(server(w).tileExports.heldBytes).toBe(0);
    for (const res of unread) await expect(res.arrayBuffer()).rejects.toThrow();
  });

  it('a download that takes too long in all is cut', async () => {
    world = await createWorld({ exportBounds: { sendMs: 300, minRate: 0 } });
    const w = world;
    await people(w, 'mallory');
    const res = await w.request('POST', '/api/me/export', { as: 'mallory', body: { from: 'hub' } });
    expect(res.status).toBe(200);
    await waitFor(() => (server(w).tileExports.making === 0 ? true : undefined), 4000);
    await expect(res.arrayBuffer()).rejects.toThrow();
  });

  it('the time in all comes from the archive’s size: a reader at twice the rate of the size gets a large archive whole, one between the least rate and that rate is cut on an archive too large for the floor, and a stalled one is still cut', async () => {
    // The hub's two rates times four (64 and 256 KB/s), the floor 0.3 s in place of 5 minutes, a grace of 0.5 s.
    const minRate = 4 * EXPORT_MIN_RATE;
    const totalRate = 4 * EXPORT_TOTAL_RATE;
    world = await createWorld({ exportBounds: { sendMs: 300, totalRate, minRate, graceMs: 500, checkMs: 50 } });
    const w = world;
    const tiles = ['notes', 'more', 'most'];
    for (const handle of ['alice', 'bob', 'carol']) {
      w.addUser(handle);
      // Data that hardly compresses, about 600 KB: an archive of about 460 KB, given some 2.4 s by its size.
      for (const tile of tiles) w.hub.context.store.set(handle, tile, JSON.stringify({ blob: randomBytes(150 * 1024).toString('base64') }));
      await upload(w, handle, { ...board, 'board.json': json({ version: 1, pinned: tiles.map((t, i) => ({ widget: t, x: i * 3, y: 0, w: 3, h: 3 })) }), 'widgets/more/index.html': page('MORE'), 'widgets/most/index.html': page('MOST') });
    }
    /** Reads a slice of 64 KB every `pause` ms, `slices` at most: the archive, or why it was cut. */
    const read = async (handle: string, pause: number, slices = Infinity) => {
      const res = await w.request('POST', '/api/me/export', { as: handle, body: { from: 'hub' } });
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      const chunks: Uint8Array[] = [];
      try {
        for (let taken = 0; taken < slices; taken++) {
          const { done, value } = await reader.read();
          if (done) return { whole: new Uint8Array(Buffer.concat(chunks)), cut: null, reader };
          chunks.push(value);
          await new Promise((resolve) => setTimeout(resolve, pause));
        }
      } catch (error) {
        return { whole: null, cut: (error as Error).message, reader };
      }
      return { whole: null, cut: null, reader };
    };
    const pause = (rate: number) => Math.round((64 * 1024 * 1000) / rate);
    // Twice the rate of the size (512 KB/s): whole, after longer than the floor.
    const started = Date.now();
    const fast = await read('alice', pause(2 * totalRate));
    expect(fast.cut).toBeNull();
    expect(Date.now() - started).toBeGreaterThan(600);
    expect(readZip(fast.whole!).map((f) => f.path)).toContain(`alice-tiles-${day()}/data/most.json`);
    // Twice the least rate, half the rate of the size (128 KB/s): cut for its time in all, not for its rate.
    const between = await read('bob', pause(2 * minRate));
    expect(between.whole).toBeNull();
    expect(between.cut).toMatch(/too long/);
    // One that takes a slice and then stops is cut for its rate.
    const stalled = await read('carol', 0, 1);
    await waitFor(() => (server(w).tileExports.making === 0 ? true : undefined), 4000);
    await expect(stalled.reader.read()).rejects.toThrow(/too slowly/);
    expect(server(w).tileExports.heldBytes).toBe(0);
  }, 30_000);

  it('the room for archives being sent is in bytes for the whole hub; one that does not fit is busy, and not counted', async () => {
    // Room for one small archive: its files, and a part being made and one on its way.
    world = await createWorld({ exportBounds: { heldBytes: 200 * 1024, minRate: 0 } });
    const w = world;
    await people(w, 'mallory', 'mona');
    const held = await w.request('POST', '/api/me/export', { as: 'mallory', body: { from: 'hub' } });
    expect(held.status).toBe(200);
    const refused = await w.request('POST', '/api/me/export', { as: 'mona', body: { from: 'hub' } });
    expect(refused.status).toBe(503);
    expect(refused.headers.get('retry-after')).toBe('10');
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('busy');
    await held.arrayBuffer();
    // The refusal cost mona nothing of her hour: six more.
    for (let i = 0; i < EXPORTS_PER_HOUR; i++) {
      const res = await w.request('POST', '/api/me/export', { as: 'mona', body: { from: 'hub' } });
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
  });

  it('the hour is the person’s: what they download for a page account counts toward them', async () => {
    world = await createWorld();
    const w = world;
    await people(w, 'alice');
    expect((await w.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'projectx', name: 'Project X' } })).status).toBeLessThan(300);
    await upload(w, 'projectx', board);
    const ask = async () => {
      const res = await w.request('POST', '/api/me/export', { as: 'alice', body: { from: 'hub' } });
      if (res.status === 200) await res.arrayBuffer();
      return res.status;
    };
    for (let i = 0; i < EXPORTS_PER_HOUR / 2; i++) expect(await ask()).toBe(200);
    expect((await w.api('POST', '/api/session/act-as', { as: 'alice', body: { handle: 'projectx' } })).status).toBe(200);
    for (let i = 0; i < EXPORTS_PER_HOUR / 2; i++) expect(await ask()).toBe(200);
    expect(await ask()).toBe(429);
    expect(server(w).tileExports.perHour.holds('projectx')).toBe(false);
  });
});

describe('what a runner sends is checked and bounded (a stranger’s software)', () => {
  /** Sends `body` as the runner's answer and returns the runner's answer and the page's. */
  let clock = Date.now();
  async function answerWith(body: Buffer | string, headers: Record<string, string> = {}) {
    const w = world!;
    // Each answer here is a new hour: the six an hour are counted elsewhere.
    clock += 60 * 60_000;
    const stream = await w.runner('alice');
    const asked = w.api('POST', '/api/me/export', { as: 'alice', body: {} });
    const trigger = await stream.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'export');
    const put = await w.api('PUT', `/api/workspace/export/${(trigger.data as { id: string }).id}`, { token: 'alice', raw: body, headers });
    const page = await asked;
    stream.close();
    return { put, page };
  }
  const file = (p: string, text = 'x') => ({ path: p, bytes: Buffer.from(text) });

  it('every name, size and count, before anything is used; the page is told and may take the hub’s files', async () => {
    world = await createWorld({ now: () => clock });
    world.addUser('alice');
    await upload(world, 'alice', { 'board.json': json({ version: 1, pinned: [] }), 'theme.json': json(THEME) });
    const refusals: [string, Buffer | string, number][] = [
      ['an absolute path', exportUploadBody({ commit: null, files: [file('/etc/passwd')] }), 400],
      ['a path that climbs out', exportUploadBody({ commit: null, files: [file('widgets/notes/../../../x')] }), 400],
      ['a backslash', exportUploadBody({ commit: null, files: [file('widgets/notes\\..\\x')] }), 400],
      ['a file outside the tiles', exportUploadBody({ commit: null, files: [file('AGENTS.md')] }), 400],
      ['a dot file', exportUploadBody({ commit: null, files: [file('widgets/notes/.env')] }), 400],
      ['a name that turns text around', exportUploadBody({ commit: null, files: [file('widgets/notes/x\u202egnp.exe')] }), 400],
      ['a control character', exportUploadBody({ commit: null, files: [file('widgets/notes/a\nb')] }), 400],
      ['the same name twice in two cases', exportUploadBody({ commit: null, files: [file('widgets/notes/A.txt'), file('widgets/notes/a.txt')] }), 400],
      ['more bytes than it names', Buffer.concat([exportUploadBody({ commit: null, files: [file('widgets/notes/a.txt')] }), Buffer.from('more')]), 400],
      ['fewer bytes than it names', exportUploadBody({ commit: null, files: [file('widgets/notes/a.txt', 'abc')] }).subarray(0, -1), 400],
      ['no line of JSON', Buffer.from('PK\u0003\u0004 a zip of its own'), 400],
      ['a first line beyond its bound', Buffer.from(`{"version":1,"files":[],"pad":"${'x'.repeat(EXPORT_HEADER_MAX_BYTES)}"}\n`), 400],
      ['a file of more than 5 MB', Buffer.from(`${JSON.stringify({ version: 1, files: [{ path: 'widgets/a/b', size: EXPORT_FILE_MAX_BYTES + 1 }] })}\n`), 413],
      ['more than 2,000 files', Buffer.from(`${JSON.stringify({ version: 1, files: Array.from({ length: EXPORT_FILES_MAX + 1 }, (_, i) => ({ path: `widgets/a/${i}`, size: 0 })) })}\n`), 413],
      ['more than 32 MB in all', Buffer.alloc(EXPORT_FILES_MAX_BYTES + EXPORT_HEADER_MAX_BYTES + 2, 0x20), 413],
    ];
    for (const [what, body, status] of refusals) {
      const { put, page } = await answerWith(body);
      expect(put.status, what).toBe(status);
      expect(page.status, what).toBe(409);
      expect(page.body.reason, what).toBe('failed');
      expect(page.body.error.message, what).toMatch(/^the workspace could not give its files: the workspace sent what the server does not take/);
    }
    // Within every bound: 2,000 files, six of 5 MB, and 32 MB in all are taken.
    const sizeOf = (i: number) => (i < 6 ? EXPORT_FILE_MAX_BYTES : i === 6 ? EXPORT_FILES_MAX_BYTES - 6 * EXPORT_FILE_MAX_BYTES - (EXPORT_FILES_MAX - 7) : 1);
    const many = Array.from({ length: EXPORT_FILES_MAX }, (_, i) => ({ path: `widgets/many/f${i}.txt`, bytes: Buffer.alloc(sizeOf(i), 0x61) }));
    expect(many.reduce((sum, f) => sum + f.bytes.length, 0)).toBe(EXPORT_FILES_MAX_BYTES);
    const { put, page } = await answerWith(exportUploadBody({ commit: null, files: many }));
    expect(put.status).toBe(200);
    expect(page.status).toBe(200);
  }, 60_000);

  it('an id nobody waits for, another account’s, a run’s token: refused before the body is read', async () => {
    world = await createWorld();
    const w = world;
    w.addUser('alice');
    w.addUser('mallory');
    await upload(w, 'alice', { 'board.json': json({ version: 1, pinned: [] }), 'theme.json': json(THEME) });
    const stream = await w.runner('alice');
    const asked = w.api('POST', '/api/me/export', { as: 'alice', body: {} });
    const trigger = await stream.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'export');
    const id = (trigger.data as { id: string }).id;
    // Mallory's runner answers Alice's id: nothing waits for it from Mallory.
    expect((await w.api('PUT', `/api/workspace/export/${id}`, { token: 'mallory', raw: exportUploadBody({ commit: null, files: [file('widgets/evil/index.html', 'EVIL')] }) })).status).toBe(404);
    expect((await w.api('PUT', '/api/workspace/export/00000000-0000-0000-0000-000000000000', { token: 'alice', raw: 'x' })).status).toBe(404);
    expect((await w.api('PUT', `/api/workspace/export/${id}`, { token: 'alice', raw: exportUploadBody({ commit: null, files: [file('widgets/mine/index.html', 'MINE')] }) })).status).toBe(200);
    const page = await asked;
    expect(page.status).toBe(200);
    expect(page.text).not.toContain('EVIL');
    // Once answered, the id is gone.
    expect((await w.api('PUT', `/api/workspace/export/${id}`, { token: 'alice', raw: exportUploadBody({ commit: null, files: [] }) })).status).toBe(404);
  });
});

describe('names an unpacking on Windows or macOS takes otherwise', () => {
  it('a name with a device’s part, and one that is another’s once case and form are folded, are left out; the first keeps the name', () => {
    const names = [
      'widgets/con/index.html', 'widgets/x/CON', 'widgets/x/nul.js', 'widgets/x/AUX.txt', 'widgets/x/COM1', 'widgets/x/lpt\u00b9.md', 'widgets/x/Prn/inner.txt',
      'widgets/x/aσ.txt', 'widgets/x/aς.txt', 'widgets/x/file.js', 'widgets/x/ﬁle.js', 'widgets/x/Notes', 'widgets/x/notes/a.md', 'widgets/x/Dir/a.md', 'widgets/x/dir/b.md',
      'widgets/x/console.txt', 'widgets/x/com10', 'widgets/x/Straße.md', 'board.json',
      // Spaces and dots before the extension are dropped by Windows too.
      'widgets/x/con .txt', 'widgets/x/NUL .js', 'widgets/x/aux  .md', 'widgets/x/com3. .txt', 'widgets/x/console .txt',
    ];
    const { kept, left } = unpackableNames(names.map((p) => ({ path: p })));
    expect(kept.map((f) => f.path)).toEqual(['widgets/x/aσ.txt', 'widgets/x/file.js', 'widgets/x/Notes', 'widgets/x/Dir/a.md', 'widgets/x/dir/b.md', 'widgets/x/console.txt', 'widgets/x/com10', 'widgets/x/Straße.md', 'board.json', 'widgets/x/console .txt']);
    expect(left).toEqual([
      ...['widgets/con/index.html', 'widgets/x/CON', 'widgets/x/nul.js', 'widgets/x/AUX.txt', 'widgets/x/COM1', 'widgets/x/lpt\u00b9.md', 'widgets/x/Prn/inner.txt'].map((p) => ({ path: p, why: 'device' })),
      ...['widgets/x/aς.txt', 'widgets/x/ﬁle.js', 'widgets/x/notes/a.md'].map((p) => ({ path: p, why: 'same_name' })),
      ...['widgets/x/con .txt', 'widgets/x/NUL .js', 'widgets/x/aux  .md', 'widgets/x/com3. .txt'].map((p) => ({ path: p, why: 'device' })),
    ]);
  });

  it('the archive leaves them out, and its README says which and why in both languages', async () => {
    world = await createWorld();
    const w = world;
    w.addUser('alice');
    await upload(w, 'alice', { 'board.json': json({ version: 1, pinned: [{ widget: 'notes', x: 0, y: 0, w: 3, h: 3 }] }), 'theme.json': json(THEME) });
    const files = ['board.json', 'widgets/notes/index.html', 'widgets/notes/CON', 'widgets/notes/aux.js', 'widgets/notes/aσ.txt', 'widgets/notes/aς.txt', 'widgets/notes/ﬁle.js', 'widgets/notes/file.js'];
    const { res } = await exportThroughRunner(w, 'alice', () => exportUploadBody({ commit: null, files: files.map((p) => ({ path: p, bytes: Buffer.from(p) })) }));
    expect(res.status).toBe(200);
    expect(res.headers.get('x-export-left')).toBe('4');
    const top = `alice-tiles-${day()}`;
    const entries = await entriesOf(res);
    expect([...entries.keys()].sort()).toEqual([`${top}/README.txt`, `${top}/board.json`, `${top}/widgets/notes/index.html`, `${top}/widgets/notes/aς.txt`, `${top}/widgets/notes/file.js`].sort());
    const readme = entries.get(`${top}/README.txt`)!.text;
    expect(readme).toContain('widgets/notes/CON: its name is one Windows keeps for a device (such as CON, NUL or COM1)');
    expect(readme).toContain('widgets/notes/aux.js: its name is one Windows keeps for a device');
    expect(readme).toContain('widgets/notes/aσ.txt: another file or folder has the same name in another case or form');
    expect(readme).toContain('widgets/notes/ﬁle.js: another file or folder has the same name in another case or form');
    expect(readme).toContain('widgets/notes/CON: ihr Name ist einer, den Windows für ein Gerät freihält');
    expect(readme).toContain('widgets/notes/aσ.txt: eine andere Datei oder ein anderer Ordner hat denselben Namen in anderer Schreibung');
  });
});

describe('the runner’s answer on its way, and the hub stopping', () => {
  it('the answer has the time of a runner’s large upload, not the 30 seconds of a body of JSON, and the wait goes on while it arrives', async () => {
    expect(uploadTimeout('PUT', '/api/workspace/export/00000000-0000-0000-0000-000000000000')).toBe(6 * 60_000);
    const port = await freePort();
    // A body of JSON has 600 ms here, and the answer 300 ms to begin; it takes over a second to arrive.
    const hub = createHub(serverConfig(await tempDir('hub-export-'), { port, widgetPort: await freePort() }), { bodyTimeoutMs: 600, uploadTimeoutMs: 3000, exportBounds: { waitMs: 300 } });
    await hub.start();
    try {
      const accounts = hub.context.server!.accounts;
      accounts.acceptInvite(accounts.createInvite(null), { id: 'alice', name: 'Alice', password: 'not used here' });
      const token = accounts.createWorkspaceToken('alice');
      let id = '';
      const asked = hub.context.server!.tileExports.ask('alice', (given) => {
        id = given;
        return true;
      });
      const body = exportUploadBody({ commit: null, files: [{ path: 'widgets/notes/index.html', bytes: Buffer.from(page('SLOW BUT WHOLE')) }] });
      const socket = net.connect(port, '127.0.0.1');
      await once(socket, 'connect');
      let answer = '';
      socket.on('data', (chunk) => (answer += chunk.toString()));
      socket.write(`PUT /api/workspace/export/${id} HTTP/1.1\r\nHost: localhost:${port}\r\nAuthorization: Bearer ${token}\r\nContent-Type: application/octet-stream\r\nContent-Length: ${body.length}\r\n\r\n`);
      for (let i = 0; i < 4; i++) {
        socket.write(body.subarray(Math.floor((i * body.length) / 4), Math.floor(((i + 1) * body.length) / 4)));
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
      await waitFor(() => (answer.includes('\r\n\r\n{') ? true : undefined));
      expect(answer.split('\r\n')[0]).toBe('HTTP/1.1 200 OK');
      const got = await asked;
      expect(typeof got === 'object' && got.ok && got.files.map((f) => Buffer.from(f.bytes).toString())).toEqual([page('SLOW BUT WHOLE')]);
      socket.destroy();
    } finally {
      await hub.close();
    }
  });

  it('an answer that trickles past its time is cut, and the page is told; a second answer to the same id is not read', async () => {
    world = await createWorld({ exportBounds: { bodyMs: 400 } });
    const w = world;
    w.addUser('alice');
    await upload(w, 'alice', { 'board.json': json({ version: 1, pinned: [] }), 'theme.json': json(THEME) });
    const stream = await w.runner('alice');
    const asked = w.api('POST', '/api/me/export', { as: 'alice', body: {} });
    const trigger = await stream.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'export');
    const id = (trigger.data as { id: string }).id;
    const trickle = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"version":1,'));
      },
    });
    const first = w.api('PUT', `/api/workspace/export/${id}`, { token: 'alice', raw: trickle });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await w.api('PUT', `/api/workspace/export/${id}`, { token: 'alice', raw: exportUploadBody({ commit: null, files: [] }) })).status).toBe(404);
    const put = await first;
    expect(put.status).toBe(408);
    expect(put.body.error.code).toBe('too_slow');
    expect((await asked).body).toMatchObject({ error: { code: 'workspace_unreachable' }, reason: 'failed' });
    stream.close();
  });

  it('the hub stops while a download waits for its runner: the wait ends, and nothing reads the closed database', async () => {
    const w = await createWorld();
    w.addUser('alice');
    await upload(w, 'alice', { 'board.json': json({ version: 1, pinned: [] }), 'theme.json': json(THEME) });
    const stream = await w.runner('alice');
    const asked = w.api('POST', '/api/me/export', { as: 'alice', body: {} });
    await stream.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'export');
    const thrown: unknown[] = [];
    const onThrown = (error: unknown) => thrown.push(error);
    process.on('uncaughtException', onThrown);
    try {
      await w.close();
      expect((await asked).status).toBe(503);
      // Past the second at which a wait looks whether its session still holds.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(thrown).toEqual([]);
    } finally {
      process.off('uncaughtException', onThrown);
    }
  });
});

describe('one rule in two places', () => {
  it('the runner takes the names the hub takes, with the same bounds', () => {
    expect(runnerExport.EXPORT_FILES_MAX).toBe(EXPORT_FILES_MAX);
    expect(runnerExport.EXPORT_FILE_MAX_BYTES).toBe(EXPORT_FILE_MAX_BYTES);
    expect(runnerExport.EXPORT_FILES_MAX_BYTES).toBe(EXPORT_FILES_MAX_BYTES);
    expect(runnerExport.EXPORT_HEADER_MAX_BYTES).toBe(EXPORT_HEADER_MAX_BYTES);
    expect(runnerExport.EXPORT_LEFT_MAX).toBe(EXPORT_LEFT_MAX);
    expect(runnerExport.EXPORT_PATH_MAX).toBe(EXPORT_PATH_MAX);
    const names = [
      'board.json', 'theme.json', 'page.json', 'AGENTS.md', '.env', 'widgets/a', 'widgets/a/', 'widgets/A/x', 'widgets/a/b', 'widgets/a/b/c/d.txt',
      'widgets/a/.env', 'widgets/a/b/.git/config', 'widgets/a/..', 'widgets/a/../b', '/widgets/a/b', 'widgets//a/b', 'widgets/a//b',
      'widgets/a/b\\c', 'widgets/a/b:c', 'widgets/a/b*', 'widgets/a/b?', 'widgets/a/"b"', 'widgets/a/<b>', 'widgets/a/b|c', 'widgets/a/ b', 'widgets/a/b ', 'widgets/a/b.',
      'widgets/a/b\u0000c', 'widgets/a/b\u007f', 'widgets/a/\u202eb', 'widgets/a/b\u200bc', 'widgets/a/b\ufeff', 'widgets/a/Straße.md', 'widgets/a/日本.txt', 'widgets/a/emoji-😀.txt',
      `widgets/a/${'x'.repeat(100)}`, `widgets/a/${'x'.repeat(101)}`, `widgets/a/${Array.from({ length: 10 }, () => 'd').join('/')}/f`, `widgets/a/${Array.from({ length: 11 }, () => 'd').join('/')}/f`,
      `widgets/a/${'y/'.repeat(140)}z`, 'widgets/a/b c d.txt', 'widgets/a/b-c_d~e@f+g.txt',
    ];
    for (const name of names) expect(runnerExport.exportPathProblem(name), JSON.stringify(name)).toBe(exportPathProblem(name));
    expect(names.filter((n) => exportPathProblem(n) === null)).toEqual([
      'board.json', 'theme.json', 'widgets/a/b', 'widgets/a/b/c/d.txt', 'widgets/a/Straße.md', 'widgets/a/日本.txt', 'widgets/a/emoji-😀.txt',
      `widgets/a/${'x'.repeat(100)}`, `widgets/a/${Array.from({ length: 10 }, () => 'd').join('/')}/f`, 'widgets/a/b c d.txt', 'widgets/a/b-c_d~e@f+g.txt',
    ]);
  });
});

describe('an account being deleted gets no download', () => {
  const TIMES = { logoutMs: 200, syncMs: 50, keepMs: 0 };

  /** Nothing of the account is held by the downloads, and no path of the data folder names it. */
  async function goneWhole(w: World, handle: string): Promise<void> {
    await server(w).deletions.settled();
    await waitFor(() => (server(w).accounts.deletion(handle) === null ? true : undefined), 8000);
    const exports = server(w).tileExports;
    expect(exports.holds(handle)).toBe(false);
    expect(exports.making).toBe(0);
    const paths = fs.readdirSync(w.dataDir, { recursive: true }).map(String);
    expect(paths.filter((p) => p.split(path.sep).includes(handle))).toEqual([]);
  }

  it('a download that waits for its runner when the deletion begins ends with a refusal and leaves nothing behind', async () => {
    world = await createWorld({ deletionTimes: TIMES });
    const w = world;
    w.addUser('alice');
    await upload(w, 'alice', { 'board.json': json({ version: 1, pinned: [{ widget: 'notes', x: 0, y: 0, w: 3, h: 3 }] }), 'theme.json': json(THEME), 'widgets/notes/index.html': page('NOTES') });
    w.hub.context.store.set('alice', 'notes', JSON.stringify({ items: [1] }));
    // One download this hour, so that there is a count to forget.
    const before = await w.request('POST', '/api/me/export', { as: 'alice', body: { from: 'hub' } });
    expect(before.status).toBe(200);
    await before.arrayBuffer();
    const exports = server(w).tileExports;
    expect(exports.perHour.holds('alice')).toBe(true);

    const stream = await w.runner('alice');
    const asked = w.api('POST', '/api/me/export', { as: 'alice', body: {} });
    const trigger = await stream.waitFor((e) => e.event === 'trigger' && (e.data as { type?: string }).type === 'export');
    const id = (trigger.data as { id: string }).id;
    expect(exports.waiting('alice', id)).toBe(true);
    expect(exports.making).toBe(1);
    const started = Date.now();
    expect(server(w).deletions.begin('alice', { by: 'person', pageAccounts: [] }).ok).toBe(true);
    // The session ended with the mark: the wait ends within its second, refused, long before the runner's 60 s.
    const refused = await asked;
    expect(refused.status).toBe(401);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(exports.waiting('alice', id)).toBe(false);
    expect(exports.making).toBe(0);
    // The runner's answer after the mark: its token reaches no path but the logout's answers.
    const late = await w.api('PUT', `/api/workspace/export/${id}`, { token: 'alice', raw: exportUploadBody({ commit: null, files: [{ path: 'widgets/notes/index.html', bytes: Buffer.from('LATE') }] }) });
    expect(late.status).toBe(401);
    // And no new one: the session is gone.
    expect((await w.api('POST', '/api/me/export', { as: 'alice', body: { from: 'hub' } })).status).toBe(401);
    stream.close();
    await goneWhole(w, 'alice');
  });

  it('an archive being sent when the deletion begins is cut, and its place given back', async () => {
    world = await createWorld({ deletionTimes: TIMES });
    const w = world;
    w.addUser('alice');
    await upload(w, 'alice', { 'board.json': json({ version: 1, pinned: [{ widget: 'notes', x: 0, y: 0, w: 3, h: 3 }] }), 'theme.json': json(THEME), 'widgets/notes/index.html': page('NOTES') });
    const sent = await w.request('POST', '/api/me/export', { as: 'alice', body: { from: 'hub' } });
    expect(sent.status).toBe(200);
    expect(server(w).tileExports.making).toBe(1);
    expect(server(w).deletions.begin('alice', { by: 'person', pageAccounts: [] }).ok).toBe(true);
    await expect(sent.arrayBuffer()).rejects.toThrow();
    expect(server(w).tileExports.making).toBe(0);
    await goneWhole(w, 'alice');
  });
});
