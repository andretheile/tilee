// Server mode, snapshots, views and signed widget URLs.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import { UrlSigner } from '../src/secrets.ts';
import type { BoardResponse, CheckResponse, HubEvent } from '../src/shared/types.ts';
import { blobFilePath, blobHash, checkSnapshotFiles, checkSnapshotUpload } from '../src/snapshots.ts';
import { boardFiles, cookiesFrom, idFor, removeTempDirs, serverConfig, tempDir } from './helpers.ts';

const BASE = 'http://localhost:4400';
const WIDGETS = 'http://localhost:4401';
const ORIGIN = 'http://localhost:4400';

let hub: Hub;
let dataDir: string;
let cookie: string;
let token: string;

beforeEach(async () => {
  dataDir = await tempDir('hub-snap-');
  hub = createHub(serverConfig(dataDir));
  cookie = await signUp('alice');
  token = hub.context.server!.accounts.createWorkspaceToken(idFor('alice'));
});
afterEach(async () => {
  await hub.close();
});
afterAll(removeTempDirs);

function request(urlPath: string, init: RequestInit & { cookie?: string; token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  if (init.cookie) headers.set('cookie', init.cookie);
  if (init.token) headers.set('authorization', `Bearer ${init.token}`);
  if ((init.method ?? 'GET') !== 'GET') headers.set('origin', ORIGIN);
  return hub.shellApp.request(`${BASE}${urlPath}`, { ...init, headers });
}

async function signUp(handle: string): Promise<string> {
  const code = hub.context.server!.accounts.createInvite(null);
  const res = await request(`/api/invites/${code}/accept`, {
    method: 'POST',
    body: JSON.stringify({ handle, name: handle, password: 'correct horse battery' }),
  });
  expect(res.status).toBe(201);
  return cookiesFrom(res).cookie;
}

function upload(kind: string, files: Record<string, unknown>, commit: unknown = '9f2c1e7', as = token) {
  return request(`/api/workspace/snapshot/${kind}`, { method: 'PUT', token: as, body: JSON.stringify({ commit, files }) });
}

async function board(view?: string, as = cookie): Promise<BoardResponse> {
  const res = await request(`/api/board${view ? `?view=${view}` : ''}`, { cookie: as });
  expect(res.status).toBe(200);
  return (await res.json()) as BoardResponse;
}

describe('uploading a snapshot', () => {
  it('serves the board from it, as the draft by default', async () => {
    expect((await upload('draft', boardFiles())).status).toBe(200);
    const body = await board();
    expect(body.mode).toBe('server');
    expect(body.user).toBe('alice');
    expect(body.view).toBe('draft');
    expect(body.board.title).toBe('Snapshot board');
    expect(body.theme.mode).toBe('dark');
    expect(Object.keys(body.widgets).sort()).toEqual(['notes', 'todo']);
    expect(body.widgets.todo?.url).toMatch(new RegExp(`^http://localhost:4401/w/${idFor('alice')}/todo/\\?v=draft&t=\\d+\\.[A-Za-z0-9_-]{43}$`));
    expect(body.widgets.todo?.refresh).toEqual({ ok: null, lastRun: null, lastSuccess: null, nextRun: null, message: '' });
    expect(body.widgets.notes?.refresh).toBeUndefined();
    expect(body.workspace).toEqual({ online: false, lastSeen: expect.any(String) });
    expect(body.hasUnpublishedChanges).toBe(true);
  });

  it('answers with an empty board and a warning before anything was uploaded', async () => {
    const body = await board();
    expect(body.board.pinned).toEqual([]);
    expect(body.problems).toEqual([{ level: 'warning', file: '.', message: expect.stringMatching(/nothing has been uploaded yet/), messageSaid: { code: 'problem.no_snapshot' } }]);
    expect(body.hasUnpublishedChanges).toBe(false);
    expect(body.workspace).toEqual({ online: false, lastSeen: null });
  });

  it('keeps draft and published apart, and tells when they differ', async () => {
    await upload('published', boardFiles());
    await upload('draft', boardFiles({ 'widgets/todo/index.html': '<!doctype html><p>todo v2</p>' }));
    const draft = await board();
    const published = await board('published');
    expect(published.view).toBe('published');
    expect(draft.widgets.todo?.revision).not.toBe(published.widgets.todo?.revision);
    expect(published.widgets.todo?.url).toContain('?v=published&');
    expect(draft.hasUnpublishedChanges).toBe(true);
    expect(published.hasUnpublishedChanges).toBe(true);

    await upload('draft', boardFiles());
    expect((await board()).hasUnpublishedChanges).toBe(false);
    expect((await request('/api/board?view=other', { cookie })).status).toBe(400);
  });

  it('stores plain files under DATA_DIR/users/<user>/snapshots/<kind>/ and replaces them whole, each a link to the store once shared', async () => {
    await upload('draft', boardFiles());
    const dir = path.join(dataDir, 'users', idFor('alice'), 'snapshots', 'draft');
    expect(fs.readFileSync(path.join(dir, 'widgets/todo/index.html'), 'utf8')).toBe('<!doctype html><p>todo v1</p>');
    // After the collector's sharing, the view's file and the store's are one file, named by its
    // SHA-256; .snapshot.json records it.
    await hub.context.server!.snapshots.collect({ share: true });
    const blob = blobFilePath(path.join(dataDir, 'snapshots', 'blobs'), blobHash('<!doctype html><p>todo v1</p>'));
    expect(fs.statSync(blob).ino).toBe(fs.statSync(path.join(dir, 'widgets/todo/index.html')).ino);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, '.snapshot.json'), 'utf8')) as { commit: string; files: Record<string, { sha256: string; bytes: number }> };
    expect(meta.commit).toBe('9f2c1e7');
    expect(meta.files['widgets/todo/index.html']).toEqual({ sha256: blobHash('<!doctype html><p>todo v1</p>'), bytes: 29 });
    const files = boardFiles();
    delete files['widgets/notes/index.html'];
    delete files['widgets/notes/widget.json'];
    await upload('draft', files);
    expect(fs.existsSync(path.join(dir, 'widgets/notes'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'widgets/todo/widget.json'))).toBe(true);
    // Nothing is left over from the swap.
    expect(fs.readdirSync(path.dirname(dir)).sort()).toEqual(['draft']);
    // A restarted hub serves the same snapshot from disk.
    await hub.close();
    hub = createHub(serverConfig(dataDir));
    expect(Object.keys((await board()).widgets)).toEqual(['todo']);
  });

  it('never writes through a link', async () => {
    const outside = await tempDir('hub-outside-');
    fs.mkdirSync(path.join(dataDir, 'users', idFor('alice')), { recursive: true });
    fs.symlinkSync(outside, path.join(dataDir, 'users', idFor('alice'), 'snapshots'));
    const res = await upload('draft', boardFiles());
    expect(res.status).toBe(500);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('validates the board files like a workspace folder', async () => {
    await upload('draft', { 'board.json': '{ nope', 'widgets/a/widget.json': '{}', 'widgets/a/index.html': '<p>' });
    const body = await board();
    expect(body.problems).toContainEqual({ level: 'error', file: 'widgets/a/widget.json', message: 'title is required' });
    expect(body.problems.find((p) => p.file === 'board.json')?.message).toMatch(/^is not valid JSON/);
    const check = (await (await request('/api/check', { token })).json()) as CheckResponse;
    expect(check.ok).toBe(false);
  });

  it('publishes board and widget events for the view that changed', async () => {
    const events: HubEvent[] = [];
    hub.context.bus.subscribe(idFor('alice'), (e) => events.push(e));
    await upload('draft', boardFiles());
    // The first time the runner is heard from, its workspace is there.
    expect(events).toEqual([{ event: 'onboarding', data: expect.objectContaining({ workspace: expect.objectContaining({ state: 'ready' }) }) }, { event: 'board', data: { view: 'draft' } }]);
    events.length = 0;
    await upload('draft', boardFiles({ 'widgets/todo/index.html': '<p>v2</p>' }));
    expect(events).toEqual([{ event: 'widget', data: { name: 'todo', revision: expect.any(String), view: 'draft' } }]);
    events.length = 0;
    // The same files again: nothing to tell.
    await upload('draft', boardFiles({ 'widgets/todo/index.html': '<p>v2</p>' }));
    expect(events).toEqual([]);
    // Publishing the same files changes nothing in the published board's widgets beyond the board.
    await upload('published', boardFiles({ 'widgets/todo/index.html': '<p>v2</p>' }));
    expect(events).toEqual([{ event: 'board', data: { view: 'published' } }]);
  });

  it('makes the uploaded widgets usable for data', async () => {
    expect((await request('/api/data/todo', { cookie })).status).toBe(404);
    await upload('published', boardFiles());
    expect((await request('/api/data/todo', { method: 'PUT', cookie, body: '{"a":1}' })).status).toBe(200);
    expect((await request('/api/data/ghost', { method: 'PUT', token, body: '{}' })).status).toBe(404);
  });
});

describe('problems the runner reports with an upload', () => {
  const put = (kind: string, problems: unknown, files = boardFiles()) =>
    request(`/api/workspace/snapshot/${kind}`, { method: 'PUT', token, body: JSON.stringify({ commit: '9f2c1e7', files, problems }) });
  const LEFT_OUT = { level: 'error', file: 'widgets/huge/index.html', message: 'left out: it has 2 MB, and a file may have at most 1 MB' };

  it("join that view's problems, on the board and in the check, and go with the next upload", async () => {
    const events: HubEvent[] = [];
    hub.context.bus.subscribe(idFor('alice'), (e) => events.push(e));
    expect((await put('draft', [LEFT_OUT])).status).toBe(200);
    expect((await put('published', [])).status).toBe(200);
    expect((await board()).problems).toContainEqual(LEFT_OUT);
    expect((await board('published')).problems).not.toContainEqual(LEFT_OUT);
    const check = (await (await request('/api/check', { token })).json()) as CheckResponse;
    expect(check.problems).toContainEqual(LEFT_OUT);
    expect(check.ok).toBe(false);
    // The same files without the problem: the board changed, and says so.
    events.length = 0;
    expect((await put('draft', undefined)).status).toBe(200);
    expect((await board()).problems).not.toContainEqual(LEFT_OUT);
    expect(events).toEqual([{ event: 'board', data: { view: 'draft' } }]);
    // They do not make the two snapshots differ: only files do.
    expect((await board()).hasUnpublishedChanges).toBe(false);
    // A restarted hub still has them.
    await put('draft', [LEFT_OUT]);
    await hub.close();
    hub = createHub(serverConfig(dataDir));
    expect((await board()).problems).toContainEqual(LEFT_OUT);
  });

  it('are at most 50, checked, and cut to length', async () => {
    expect((await put('draft', Array.from({ length: 50 }, () => LEFT_OUT))).status).toBe(200);
    const tooMany = await put('draft', Array.from({ length: 51 }, () => LEFT_OUT));
    expect(tooMany.status).toBe(400);
    expect(await tooMany.json()).toMatchObject({ error: { code: 'invalid_body', message: expect.stringMatching(/at most 50/) } });
    for (const bad of [
      'not a list',
      [{ level: 'fatal', file: 'x', message: 'm' }],
      [{ level: 'error', file: 7, message: 'm' }],
      [{ level: 'error', file: 'x' }],
      [{ level: 'error', file: 'x', message: '   ' }],
      [null],
    ]) {
      expect((await put('draft', bad)).status, JSON.stringify(bad)).toBe(400);
    }
    await put('draft', [{ level: 'warning', file: `widgets/${'x'.repeat(500)}`, message: `line one\nline two ${'y'.repeat(1000)}` }]);
    const problem = (await board()).problems.find((p) => p.file.startsWith('widgets/xxx'));
    expect(problem?.file).toHaveLength(200);
    expect(problem?.message).toHaveLength(500);
    expect(problem?.message).toMatch(/^line one line two y/);
  });
});

describe('snapshot validation', () => {
  it('refuses every path that is not one of the four allowed kinds', async () => {
    const bad = [
      '../board.json',
      '/board.json',
      'board.json/',
      './board.json',
      'Board.json',
      'refresh.mjs',
      'AGENTS.md',
      '.board/config.json',
      'widgets/todo/refresh.mjs',
      'widgets/todo/data.json',
      'widgets/Todo/index.html',
      'widgets/-x/index.html',
      'widgets/todo/sub/index.html',
      'widgets/todo/../board.json',
      'widgets/../board.json',
      'widgets//index.html',
      'widgets\\todo\\index.html',
      `widgets/${'a'.repeat(41)}/index.html`,
      '__proto__',
      'widgets/todo/index.html\u0000',
    ];
    for (const rel of bad) {
      const res = await upload('draft', { [rel]: 'x' });
      expect(res.status, rel).toBe(400);
      expect(await res.json(), rel).toMatchObject({ error: { code: 'invalid_path' } });
    }
    expect(fs.existsSync(path.join(dataDir, 'users', idFor('alice'), 'snapshots', 'draft'))).toBe(false);
  });

  it('refuses a malformed body, kind or commit', async () => {
    expect((await upload('draft', { 'board.json': 42 })).status).toBe(400);
    expect((await upload('other', {})).status).toBe(404);
    expect((await upload('draft', {}, 'not a sha')).status).toBe(400);
    const notJson = await request('/api/workspace/snapshot/draft', { method: 'PUT', token, body: '{' });
    expect(notJson.status).toBe(400);
    expect((await request('/api/workspace/snapshot/draft', { method: 'PUT', token, body: '[]' })).status).toBe(400);
    // A missing commit is allowed (a repository without commits).
    expect((await upload('draft', {}, null)).status).toBe(200);
  });

  it('enforces 1 MB per file, 200 widgets and 8 MB per snapshot', async () => {
    const mb = 1024 * 1024;
    const tooBig = await upload('draft', { 'widgets/a/index.html': 'x'.repeat(mb + 1) });
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toMatchObject({ error: { code: 'file_too_large' } });
    // Counted in UTF-8 bytes: 2 bytes per character here.
    expect((await upload('draft', { 'widgets/a/index.html': 'é'.repeat(mb / 2 + 1) })).status).toBe(413);
    expect((await upload('draft', { 'widgets/a/index.html': 'x'.repeat(mb) })).status).toBe(200);

    const many: Record<string, string> = {};
    for (let i = 0; i < 201; i++) many[`widgets/w${i}/widget.json`] = '{}';
    const tooMany = await upload('draft', many);
    expect(tooMany.status).toBe(413);
    expect(await tooMany.json()).toMatchObject({ error: { code: 'too_many_widgets' } });

    const large: Record<string, string> = {};
    for (let i = 0; i < 9; i++) large[`widgets/w${i}/index.html`] = 'x'.repeat(mb - 10);
    const tooLarge = await upload('draft', large);
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.json()).toMatchObject({ error: { code: 'snapshot_too_large' } });
  });

  it('checkSnapshotFiles accepts exactly the allowed files', () => {
    expect(checkSnapshotFiles(boardFiles(), 'published')).toEqual({ ok: true });
    expect(checkSnapshotFiles({}, 'published')).toEqual({ ok: true });
  });

  it('refuses a body of very many names at the first one that is none of a snapshot\'s, or at the first tile past the limit', async () => {
    // Each body ends in a name whose text is no string: a check that took every name first would
    // answer with that one. Stopping where the path or the count is wrong answers as the checks of
    // paths and tiles do, and does no work for the names after it.
    const body = (names: string[]) => new TextEncoder().encode(`{"files":{${[...names.map((n) => `${JSON.stringify(n)}:""`), '"last":0'].join(',')}}}`);
    const junk = Array.from({ length: 100_000 }, (_, i) => `k${i}`);
    const refusedPath = await checkSnapshotUpload(body(junk), 'published');
    expect(refusedPath).toMatchObject({ ok: false, status: 400, code: 'invalid_path' });
    expect((refusedPath as { message: string }).message).toMatch(/^"k0" may not be uploaded/);
    const tiles = Array.from({ length: 100_000 }, (_, i) => `widgets/w${i}/index.html`);
    expect(await checkSnapshotUpload(body(tiles), 'draft')).toEqual({
      ok: false,
      status: 413,
      code: 'too_many_widgets',
      message: 'the snapshot has more than 200 widgets; at most 200 are allowed',
    });
    // At the limit, the name that is no string is still found.
    expect(await checkSnapshotUpload(body(tiles.slice(0, 200)), 'draft')).toMatchObject({ ok: false, status: 400, code: 'invalid_body', message: 'files["last"] must be a string' });
  });
});

describe('widget documents in server mode', () => {
  const get = (url: string) => hub.widgetApp.request(url);

  it('are served with a valid token, from the right view', async () => {
    await upload('published', boardFiles());
    await upload('draft', boardFiles({ 'widgets/todo/index.html': '<!doctype html><p>todo v2</p>' }));
    const draft = await get((await board()).widgets.todo!.url);
    expect(draft.status).toBe(200);
    expect(await draft.text()).toContain('todo v2');
    expect(draft.headers.get('content-security-policy')).toContain("frame-ancestors http://localhost:4400");
    const published = await get((await board('published')).widgets.todo!.url);
    expect(await published.text()).toContain('todo v1');
  });

  it('answer 403 without a valid token: missing, tampered, expired, or for another widget, view or user', async () => {
    await upload('draft', boardFiles());
    const url = new URL((await board()).widgets.todo!.url);
    const t = url.searchParams.get('t')!;
    const [expiry, mac] = t.split('.') as [string, string];
    const flip = (s: string) => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
    const signer = new UrlSigner(Buffer.alloc(32, 7));
    const cases = [
      `${WIDGETS}/w/${idFor('alice')}/todo/`,
      `${WIDGETS}/w/${idFor('alice')}/todo/?v=draft`,
      `${WIDGETS}/w/${idFor('alice')}/todo/?v=draft&t=`,
      `${WIDGETS}/w/${idFor('alice')}/todo/?v=draft&t=${expiry}.${flip(mac)}`,
      `${WIDGETS}/w/${idFor('alice')}/todo/?v=draft&t=${Number(expiry) + 3600}.${mac}`,
      `${WIDGETS}/w/${idFor('alice')}/todo/?v=published&t=${t}`,
      `${WIDGETS}/w/${idFor('alice')}/notes/?v=draft&t=${t}`,
      `${WIDGETS}/w/${idFor('bob')}/todo/?v=draft&t=${t}`,
      `${WIDGETS}/w/${idFor('alice')}/todo/?v=other&t=${t}`,
      // Signed with another secret.
      `${WIDGETS}/w/${idFor('alice')}/todo/?v=draft&t=${signer.sign(idFor('alice'), 'todo', 'draft')}`,
    ];
    for (const candidate of cases) {
      const res = await get(candidate);
      expect(res.status, candidate).toBe(403);
      expect(res.headers.get('content-security-policy'), candidate).toMatch(/^default-src 'none'/);
    }
    expect((await get(url.href)).status).toBe(200);
  });

  it('expire after 12 hours', () => {
    let now = Date.parse('2026-11-25T12:00:00Z');
    const signer = new UrlSigner(Buffer.alloc(32, 1), () => now);
    const token = signer.sign(idFor('alice'), 'todo', 'draft');
    expect(signer.verify(token, idFor('alice'), 'todo', 'draft')).toBe(true);
    now += 12 * 3600_000 - 1000;
    expect(signer.verify(token, idFor('alice'), 'todo', 'draft')).toBe(true);
    now += 2000;
    expect(signer.verify(token, idFor('alice'), 'todo', 'draft')).toBe(false);
  });

  it('keep the query string when adding the trailing slash', async () => {
    const res = await get(`${WIDGETS}/w/${idFor('alice')}/todo?v=draft&t=x`);
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe(`/w/${idFor('alice')}/todo/?v=draft&t=x`);
  });

  it('keep the hub secret in DATA_DIR/secret across restarts', async () => {
    await upload('draft', boardFiles());
    const url = (await board()).widgets.todo!.url;
    const secret = fs.readFileSync(path.join(dataDir, 'secret'), 'utf8');
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.statSync(path.join(dataDir, 'secret')).mode & 0o077).toBe(0);
    await hub.close();
    hub = createHub(serverConfig(dataDir));
    expect((await get(url)).status).toBe(200);
  });
});

describe('a second user', () => {
  it('cannot read the first user\'s board, data or widget documents', async () => {
    await upload('draft', boardFiles());
    await upload('published', boardFiles());
    await request('/api/data/todo', { method: 'PUT', cookie, body: JSON.stringify({ secret: 'alice only' }) });
    const aliceUrl = (await board()).widgets.todo!.url;

    const bob = await signUp('bob');
    const bobBoard = await board(undefined, bob);
    expect(bobBoard.user).toBe('bob');
    expect(bobBoard.widgets).toEqual({});
    expect(bobBoard.board.title).not.toBe('Snapshot board');
    expect((await request('/api/data/todo', { cookie: bob })).status).toBe(404);
    expect((await request('/api/board?user=alice', { cookie: bob })).status).toBe(200);
    expect(((await (await request('/api/board?user=alice', { cookie: bob })).json()) as BoardResponse).user).toBe('bob');

    // Bob's own widget of the same name gives him his own data, never Alice's.
    const bobToken = hub.context.server!.accounts.createWorkspaceToken(idFor('bob'));
    await upload('draft', boardFiles(), '9f2c1e7', bobToken);
    expect(await (await request('/api/data/todo', { cookie: bob })).json()).toEqual({ data: null, updatedAt: null, by: null });
    // His token for his todo does not open Alice's.
    const bobUrl = new URL((await board(undefined, bob)).widgets.todo!.url);
    const swapped = aliceUrl.replace(/t=[^&]+/, `t=${bobUrl.searchParams.get('t')}`);
    expect((await hub.widgetApp.request(swapped)).status).toBe(403);
  });
});

describe('runtime errors and check in server mode', () => {
  const report = (widget: string, view?: string) =>
    request('/api/widget-errors', { method: 'POST', cookie, body: JSON.stringify({ widget, message: `${widget} broke`, view }) });

  it('are kept per view, and check reports the draft', async () => {
    await upload('draft', boardFiles());
    await upload('published', boardFiles());
    expect((await report('todo', 'published')).status).toBe(200);
    let check = (await (await request('/api/check', { token })).json()) as CheckResponse;
    expect(check.runtimeErrors).toEqual([]);
    expect((await report('notes')).status).toBe(200);
    check = (await (await request('/api/check', { token })).json()) as CheckResponse;
    expect(check.runtimeErrors.map((e) => e.widget)).toEqual(['notes']);
    expect(check.ok).toBe(false);
    expect((await report('notes', 'nope')).status).toBe(400);
  });

  it('drops a widget\'s draft errors when its draft changes', async () => {
    await upload('draft', boardFiles());
    await report('todo');
    await upload('draft', boardFiles({ 'widgets/todo/index.html': '<p>fixed</p>' }));
    const check = (await (await request('/api/check', { token })).json()) as CheckResponse;
    expect(check.runtimeErrors).toEqual([]);
  });

  it('counts the browsers that have the board open', async () => {
    await upload('draft', boardFiles());
    expect(((await (await request('/api/check', { token })).json()) as CheckResponse).viewers).toBe(0);
    const stop = hub.context.bus.subscribe(idFor('alice'), () => {});
    hub.context.bus.subscribe(idFor('bob'), () => {});
    expect(((await (await request('/api/check', { token })).json()) as CheckResponse).viewers).toBe(1);
    stop();
  });
});
