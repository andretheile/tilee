// A tile's libraries come from the hub. A stand-in serves both code hosts (an
// HTTPS server on this machine, reached only because the test passes its authority, its address
// policy and its lookup in code); the real hosts are never reached.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { HubOptions } from '../src/hub.ts';
import { Database } from '../src/sqlite-db.ts';
import { createHub } from './test-hub.ts';
import { openLocalLibraryDb, TileLibraries } from '../src/tile-libraries.ts';
import { widgetCsp } from '../src/widget-server.ts';
import type { LibraryBounds, LibraryFetch } from '../src/tile-libraries.ts';
import { allowOnly, galleryStandIn, testLookup, type GalleryStandIn } from './gallery-stand-in.ts';
import { boardFiles, copyFixture, freePort, idFor, removeTempDirs, tempDir, testConfig } from './helpers.ts';
import { BASE, createWorld, type World } from './world.ts';

afterAll(removeTempDirs);

const WIDGETS = 'http://localhost:4401';
const CLASSIC = '/npm/chart.js@4.4.1/dist/chart.umd.min.js';
const MODULE = '/npm/d3@7.9.0/+esm';
const PART = '/npm/d3-array@3.2.4/+esm';
const CDNJS = '/ajax/libs/three.js/r128/three.min.js';
const NAMES = ['jsdelivr.test', 'cdnjs.test'];

let standIn: GalleryStandIn | null = null;
let world: World | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
  await standIn?.close();
  standIn = null;
});

async function restart(): Promise<void> {
  await world?.close();
  world = null;
  await standIn?.close();
  standIn = null;
}

const lookup = () => testLookup({ 'jsdelivr.test': ['127.0.0.1'], 'cdnjs.test': ['127.0.0.1'], 'evil.test': ['127.0.0.1'] });

/** The stand-in as both hosts, in code. */
function fetchFrom(port: number, ca: string, look = lookup()): LibraryFetch {
  return { bases: { jsdelivr: `https://jsdelivr.test:${port}`, cdnjs: `https://cdnjs.test:${port}` }, policy: allowOnly('127.0.0.1'), lookup: look, ca };
}

/** A hub in server mode whose libraries come from the stand-in, with alice and bob. */
async function start(options: { bounds?: Partial<LibraryBounds>; direct?: boolean; look?: ReturnType<typeof lookup>; port?: number; hub?: HubOptions } = {}): Promise<World> {
  standIn = await galleryStandIn(NAMES);
  standIn.answers.set(CLASSIC, 'window.Chart = function () {};\n');
  standIn.answers.set(MODULE, `import{a}from"${PART}";export const d3={a};\n`);
  standIn.answers.set(PART, 'export const a = 1;\n');
  standIn.answers.set(CDNJS, 'window.THREE = {};\n');
  world = await createWorld({
    ...options.hub,
    config: { pages: true, ...(options.direct ? { tileLibraries: 'direct' as const } : {}) },
    libraryFetch: fetchFrom(options.port ?? standIn.port, standIn.ca, options.look),
    libraryBounds: options.bounds,
  });
  world.addUser('alice');
  world.addUser('bob');
  return world;
}

/** A tile's page that names the given addresses: classic scripts, and a module for `+esm`. */
function pageNaming(...addresses: string[]): string {
  const tags = addresses.map((a) => (a.endsWith('/+esm') ? `<script type="module">import * as m from '${a}'; window.m = m;</script>` : `<script src="${a}"></script>`));
  return `<!doctype html><html><head>${tags.join('\n')}</head><body><p>a tile</p></body></html>`;
}

async function upload(w: World, who: string, html: string, view: 'draft' | 'published' = 'draft'): Promise<void> {
  const res = await w.api('PUT', `/api/workspace/snapshot/${view}`, { token: who, body: { commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': html }) } });
  expect(res.status, res.text).toBe(200);
  await w.hub.context.libraries.settled();
}

const mirror = (w: World, p: string, headers: Record<string, string> = {}, method = 'GET') => w.hub.widgetApp.request(`${WIDGETS}${p}`, { method, headers });
const requested = (p: string) => standIn!.requests.filter((r) => r.path === p).length;
const libraryProblems = (problems: { message: string; level: string }[]) => problems.filter((p) => /code host|not given to the tile|not fetched for now|without https/.test(p.message));

describe('a stored tile names a script: the hub fetches it once and serves it', () => {
  it('fetches each named script and its parts once, with nothing of anyone, and serves them byte for byte from the tiles\' origin', async () => {
    const w = await start();
    const html = pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`, `https://cdn.jsdelivr.net${MODULE}`, `//cdnjs.cloudflare.com${CDNJS}`).replace('<script src="https', '<script integrity="sha384-x" crossorigin="anonymous" src="https');
    await upload(w, 'alice', html);
    expect(standIn!.requests.map((r) => r.path).sort()).toEqual([CDNJS, CLASSIC, MODULE, PART].sort());
    for (const r of standIn!.requests) {
      expect(r.headers['user-agent']).toBe('Tilee-libraries/1');
      expect(r.headers['accept-encoding']).toBe('identity');
      for (const header of ['cookie', 'referer', 'authorization', 'origin', 'x-forwarded-for']) expect(r.headers[header], header).toBeUndefined();
      expect(String(r.headers.host)).toMatch(/^(jsdelivr|cdnjs)\.test:\d+$/);
    }
    expect(standIn!.requests.find((r) => r.path === CDNJS)?.headers.host).toBe(`cdnjs.test:${standIn!.port}`);
    for (const p of [CLASSIC, MODULE, PART, CDNJS]) {
      const res = await mirror(w, p, { 'sec-fetch-dest': 'script', origin: 'null' });
      expect(res.status, p).toBe(200);
      expect(await res.text()).toBe(standIn!.answers.get(p));
      expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    }
    // The document: the tiles' origin in place of the hosts', every other byte as it was (the integrity value too).
    const board = await w.api('GET', '/api/board', { as: 'alice' });
    expect(libraryProblems(board.body.problems)).toEqual([]);
    const doc = await w.hub.widgetApp.request(board.body.widgets.todo.url);
    expect(doc.status).toBe(200);
    expect(doc.headers.get('content-security-policy')).toBe(widgetCsp(w.hub.config.publicOrigin, WIDGETS));
    expect(doc.headers.get('content-security-policy')).not.toContain('jsdelivr');
    const sent = await doc.text();
    expect(sent).not.toMatch(/cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com/);
    expect(sent).toContain(`<script integrity="sha384-x" crossorigin="anonymous" src="${WIDGETS}${CLASSIC}"></script>`);
    expect(sent).toContain(`import * as m from '${WIDGETS}${MODULE}'`);
    expect(sent).toContain(`<script src="${WIDGETS}${CDNJS}"></script>`);
    // Stored again, published, shown again: nothing is asked for again.
    await upload(w, 'alice', html, 'published');
    await upload(w, 'bob', html);
    await w.api('GET', '/api/board?view=published', { as: 'alice' });
    await w.hub.context.libraries.settled();
    expect(standIn!.requests.length).toBe(4);
  });

  it('a request that comes while its script is being fetched waits for it', async () => {
    const w = await start();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    standIn!.answers.set(CLASSIC, (_req, res) => void held.then(() => res.writeHead(200).end('window.late = 1;')));
    const put = w.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`) }) } });
    expect((await put).status).toBe(200);
    const asked = mirror(w, CLASSIC);
    setTimeout(release, 300);
    const res = await asked;
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('window.late = 1;');
  });
});

describe('only what a tile here names', () => {
  it('a script no stored tile names is never fetched: asked for by a stranger, by a signed-in person, through a tile\'s frame', async () => {
    const w = await start();
    const other = '/npm/other@1.0.0/x.js';
    standIn!.answers.set(other, 'window.other = 1;');
    const asking: Record<string, string>[] = [{}, { cookie: 'board_session=anything' }, { 'sec-fetch-dest': 'script', origin: 'null', 'sec-fetch-site': 'cross-site' }];
    for (const headers of asking) {
      expect((await mirror(w, other, headers)).status).toBe(404);
    }
    // Named only by a board's text that bob sends nowhere, and by a page that is not stored: nothing.
    await w.api('GET', '/api/board', { as: 'bob' });
    await w.hub.context.libraries.settled();
    expect(requested(other)).toBe(0);
    expect(standIn!.requests.length).toBe(0);
    // A stranger asking again for a script that failed does not make the hub try it again.
    standIn!.answers.delete(CLASSIC);
    await upload(w, 'alice', pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`));
    expect(requested(CLASSIC)).toBe(1);
    for (let i = 0; i < 3; i++) expect((await mirror(w, CLASSIC)).status).toBe(404);
    await w.hub.context.libraries.settled();
    expect(requested(CLASSIC)).toBe(1);
  });

  it('names go with the page that named them, and with the account (ON DELETE CASCADE)', async () => {
    const w = await start();
    await upload(w, 'alice', pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`));
    const db = w.hub.context.server!.db;
    const libraries = w.hub.context.libraries;
    expect(db.prepare(`SELECT path FROM tile_library_names WHERE user_id = '${idFor('alice')}'`).all()).toEqual([{ path: CLASSIC }]);
    await upload(w, 'alice', pageNaming(`https://cdn.jsdelivr.net${MODULE}`));
    expect(db.prepare(`SELECT path FROM tile_library_names WHERE user_id = '${idFor('alice')}'`).all()).toEqual([{ path: MODULE }]);
    for (const table of ['tile_library_names', 'tile_library_views', 'tile_library_days', 'tile_library_hub_days', 'tile_library_files', 'tile_library_parts']) {
      const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string }).sql;
      expect(sql, table).toMatch(/STRICT\s*$/);
    }
    // An account with names of each view and counts of a day, then gone.
    db.prepare(`INSERT INTO users (id, handle, name, password, created_at) VALUES ('${idFor('old')}', 'old', 'Old', 'x', '2026-11-01T00:00:00Z')`).run();
    libraries.board(idFor('old'), 'draft', 'one', new Map([['todo', pageNaming(`https://cdnjs.cloudflare.com${CDNJS}`)]]));
    libraries.shown(idFor('old'), pageNaming(`https://cdn.jsdelivr.net${MODULE}`));
    await libraries.settled();
    const count = (table: string) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = '${idFor('old')}'`).get();
    for (const table of ['tile_library_names', 'tile_library_views', 'tile_library_days']) expect(count(table), table).not.toEqual({ n: 0 });
    db.prepare(`DELETE FROM users WHERE id = '${idFor('old')}'`).run();
    for (const table of ['tile_library_names', 'tile_library_views', 'tile_library_days']) expect(count(table), table).toEqual({ n: 0 });
  });

  it('the collector drops a file no name reaches an hour after it was kept, its bytes, and a preview\'s names a week after they were shown', async () => {
    const w = await start();
    const libraries = w.hub.context.libraries;
    await upload(w, 'alice', pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`));
    libraries.shown(idFor('bob'), pageNaming(`https://cdnjs.cloudflare.com${CDNJS}`));
    await libraries.settled();
    const db = w.hub.context.server!.db;
    const dir = path.join(w.dataDir, 'tile-libraries');
    const sha = (db.prepare('SELECT sha256 FROM tile_library_files WHERE path = ?').get(CLASSIC) as { sha256: string }).sha256;
    expect(fs.existsSync(path.join(dir, sha))).toBe(true);
    await upload(w, 'alice', pageNaming());
    // Still within the hour: kept.
    await libraries.collect();
    expect(db.prepare('SELECT COUNT(*) AS n FROM tile_library_files WHERE path = ?').get(CLASSIC)).toEqual({ n: 1 });
    const longAgo = Date.now() - 2 * 3600_000;
    db.prepare('UPDATE tile_library_files SET at = ?').run(longAgo);
    fs.utimesSync(path.join(dir, sha), new Date(longAgo), new Date(longAgo));
    await libraries.collect();
    expect(db.prepare('SELECT path FROM tile_library_files').all()).toEqual([{ path: CDNJS }]);
    expect(fs.existsSync(path.join(dir, sha))).toBe(false);
    db.prepare("UPDATE tile_library_names SET named_at = ? WHERE view = 'shown'").run(Date.now() - 8 * 24 * 3600_000);
    await libraries.collect();
    expect(db.prepare("SELECT COUNT(*) AS n FROM tile_library_names WHERE view = 'shown'").get()).toEqual({ n: 0 });
    await libraries.collect();
    expect(db.prepare('SELECT COUNT(*) AS n FROM tile_library_files').get()).toEqual({ n: 0 });
  });

  it('two processes of one hub fetch a script once: the claim is in the database', async () => {
    const w = await start();
    const server = w.hub.context.server!;
    const second = new TileLibraries({ mode: 'hub', db: () => server.db, dir: path.join(w.dataDir, 'tile-libraries'), workers: w.hub.context.workers, fetch: fetchFrom(standIn!.port, standIn!.ca), log: () => {} });
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    standIn!.answers.set(CLASSIC, (_req, res) => void held.then(() => res.writeHead(200).end('window.once = 1;')));
    const page = new Map([['todo', pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`)]]);
    w.hub.context.libraries.board(idFor('alice'), 'draft', 'one', page);
    second.board(idFor('bob'), 'draft', 'two', page);
    // The other process's request waits for the file the first one fetches.
    const waiting = second.answer(CLASSIC);
    release();
    await w.hub.context.libraries.settled();
    await second.settled();
    expect(requested(CLASSIC)).toBe(1);
    expect((await waiting) !== null && (await waiting) !== 'busy').toBe(true);
    second.close();
  });
});

describe('an account that is deleted', () => {
  const TIMES = { logoutMs: 200, syncMs: 50, keepMs: 0 };

  it('its names, views and counts go at once; a file only it named goes at the collector\'s next round; one another account names stays and is served', async () => {
    const w = await start({ hub: { deletionTimes: TIMES } });
    const server = w.hub.context.server!;
    const db = server.db;
    const libraries = w.hub.context.libraries;
    await upload(w, 'alice', pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`, `https://cdnjs.cloudflare.com${CDNJS}`));
    await upload(w, 'alice', pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`), 'published');
    await upload(w, 'bob', pageNaming(`https://cdnjs.cloudflare.com${CDNJS}`));
    libraries.shown(idFor('alice'), pageNaming(`https://cdn.jsdelivr.net${MODULE}`));
    await libraries.settled();
    const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = '${idFor('alice')}'`).get() as { n: number }).n;
    for (const table of ['tile_library_names', 'tile_library_views', 'tile_library_days']) expect(count(table), table).toBeGreaterThan(0);
    const shaOf = (p: string) => (db.prepare("SELECT sha256 FROM tile_library_files WHERE path = ? AND state = 'kept'").get(p) as { sha256: string } | undefined)?.sha256;
    const dir = path.join(w.dataDir, 'tile-libraries');
    const alone = [CLASSIC, MODULE, PART].map((p) => shaOf(p)!);
    for (const sha of alone) expect(fs.existsSync(path.join(dir, sha))).toBe(true);

    expect(server.deletions.begin(idFor('alice'), { by: 'admin', pageAccounts: 'all' }).ok).toBe(true);
    await server.deletions.settled();
    expect(server.accounts.user(idFor('alice'))).toBeNull();
    // At once: nothing that names the account.
    for (const table of ['tile_library_names', 'tile_library_views', 'tile_library_days']) expect(count(table), table).toBe(0);
    expect(JSON.stringify(db.prepare('SELECT * FROM tile_library_files').all())).not.toContain('alice');
    // The collector's next round, once the files are older than its hour: what only alice named goes, bytes too.
    const longAgo = Date.now() - 2 * 3600_000;
    db.prepare('UPDATE tile_library_files SET at = ?').run(longAgo);
    for (const entry of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, entry), new Date(longAgo), new Date(longAgo));
    await libraries.collect();
    expect(db.prepare('SELECT path FROM tile_library_files').all()).toEqual([{ path: CDNJS }]);
    for (const sha of alone) expect(fs.existsSync(path.join(dir, sha))).toBe(false);
    // Bob's stays, is served, and is not asked for again.
    const res = await mirror(w, CDNJS, { 'sec-fetch-dest': 'script' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(standIn!.answers.get(CDNJS));
    expect(requested(CDNJS)).toBe(1);
  });

  it('from its mark on nothing is fetched for it: a waiting fetch is let go, for whoever else names the file', async () => {
    const w = await start({ bounds: { atOnce: 1 }, hub: { deletionTimes: TIMES, deletionAfterStep: (_user, step) => (step === 'marked' ? 'stop' : undefined) } });
    const server = w.hub.context.server!;
    const db = server.db;
    const libraries = w.hub.context.libraries;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    for (const p of [CLASSIC, CDNJS]) standIn!.answers.set(p, (_req, res) => void held.then(() => res.writeHead(200).end(`window.from = '${p}';`)));
    // One fetch under way, one waiting for its turn (atOnce 1).
    const put = await w.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`, `https://cdnjs.cloudflare.com${CDNJS}`) }) } });
    expect(put.status, put.text).toBe(200);
    expect(db.prepare("SELECT path FROM tile_library_files WHERE state = 'fetching' ORDER BY path").all()).toEqual([{ path: CDNJS }, { path: CLASSIC }]);
    // The mark: alice is being deleted (and stays so here: the deletion stops after its first step).
    expect(server.deletions.begin(idFor('alice'), { by: 'admin', pageAccounts: 'all' }).ok).toBe(true);
    expect(server.accounts.suspended(idFor('alice'))).toBe(true);
    release();
    await libraries.settled();
    // The one under way ended and is kept; the waiting one was let go, never asked for.
    expect(standIn!.requests.length).toBe(1);
    const fetched = standIn!.requests[0]!.path;
    const letGo = fetched === CLASSIC ? CDNJS : CLASSIC;
    expect(db.prepare('SELECT path, state FROM tile_library_files ORDER BY path').all()).toEqual([{ path: fetched, state: 'kept' }]);
    // Nothing of hers makes the hub fetch: her board, a preview, a view stored, the collector's retries.
    const other = '/npm/other@1.0.0/x.js';
    standIn!.answers.set(other, 'window.other = 1;');
    libraries.board(idFor('alice'), 'draft', 'later', new Map([['todo', pageNaming(`https://cdn.jsdelivr.net${other}`)]]));
    libraries.stored(idFor('alice'), 'published', 'later', new Map([['todo', pageNaming(`https://cdn.jsdelivr.net${other}`)]]));
    libraries.shown(idFor('alice'), pageNaming(`https://cdn.jsdelivr.net${other}`));
    await libraries.collect();
    await libraries.settled();
    expect(requested(other)).toBe(0);
    expect(requested(letGo)).toBe(0);
    // Bob names what alice's claim held: it is fetched for him.
    await upload(w, 'bob', pageNaming(letGo.startsWith('/npm/') ? `https://cdn.jsdelivr.net${letGo}` : `https://cdnjs.cloudflare.com${letGo}`));
    expect(requested(letGo)).toBe(1);
    expect((await mirror(w, letGo)).status).toBe(200);
  });
});

describe('what is served can never be a document', () => {
  it('a kept file, whatever its bytes, is a script with a fixed type, never sniffed, a document that may do nothing, framed nowhere, without a cookie', async () => {
    const w = await start();
    const html = '/npm/evil@1.0.0/x.js';
    standIn!.answers.set(html, '<!doctype html><script>alert(document.domain)</script>');
    await upload(w, 'alice', pageNaming(`https://cdn.jsdelivr.net${html}`));
    const ok = await mirror(w, html, { cookie: 'x=1' });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    expect(ok.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'; sandbox");
    expect(ok.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(ok.headers.get('access-control-allow-credentials')).toBeNull();
    expect(ok.headers.get('set-cookie')).toBeNull();
    expect(ok.headers.get('referrer-policy')).toBe('no-referrer');
    expect(ok.headers.get('content-disposition')).toBeNull();
    const etag = ok.headers.get('etag')!;
    expect((await mirror(w, html, { 'if-none-match': etag })).status).toBe(304);
    const head = await mirror(w, html, {}, 'HEAD');
    expect([head.status, await head.text()]).toEqual([200, '']);
    // As a page, a frame, an object, a worker, a service worker, a style sheet: refused.
    for (const dest of ['document', 'iframe', 'frame', 'object', 'embed', 'worker', 'sharedworker', 'serviceworker', 'style', 'image']) {
      const res = await mirror(w, html, { 'sec-fetch-dest': dest });
      expect(res.status, dest).toBe(403);
      expect(res.headers.get('content-security-policy'), dest).toMatch(/sandbox/);
      expect(res.headers.get('content-type'), dest).not.toMatch(/html/);
    }
    expect((await mirror(w, html, { 'service-worker': 'script', 'sec-fetch-dest': 'script' })).status).toBe(403);
    expect((await mirror(w, html, {}, 'POST')).status).toBe(405);
    // Another address of it is none.
    for (const p of [`${html}?x=1`, `${html}/`, html.replace('x.js', '%78.js'), html.replace('evil', 'EVIL'), html.replace('1.0.0', '1.0')]) {
      const res = await mirror(w, p);
      expect(res.status, p).toBe(404);
      expect(res.headers.get('content-type'), p).toBe('text/plain; charset=utf-8');
      expect(res.headers.get('cache-control'), p).toBe('no-store');
    }
  });

  it('what the tiles\' origin holds is out of the mirror\'s reach: a path out of it is no file of it', async () => {
    const w = await start();
    for (const p of ['/npm/../w/alice/todo/', '/npm/x@1.0.0/../../f/abc', '/npm/%2e%2e/w/alice/todo/', '/ajax/libs/..%2f..%2fw/x/1.0.0/x.js']) {
      const res = await mirror(w, p);
      expect(res.headers.get('content-type') ?? '', p).not.toMatch(/javascript/);
      expect(res.status, p).not.toBe(200);
    }
  });
});

describe('what the hub asks for, and when it cannot get it', () => {
  it('a redirect, also one that leaves the hosts, is not followed, and the tile\'s problems say so', async () => {
    const look = lookup();
    const w = await start({ look });
    standIn!.answers.set(CLASSIC, (_req, res) => res.writeHead(302, { location: 'https://evil.test/x.js' }).end());
    await upload(w, 'alice', pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`));
    expect(requested(CLASSIC)).toBe(1);
    expect(look.asked.get('evil.test')).toBeUndefined();
    expect((await mirror(w, CLASSIC)).status).toBe(404);
    const check = await w.api('GET', '/api/check', { token: 'alice' });
    expect(check.body.ok).toBe(false);
    const problems = libraryProblems(check.body.problems);
    expect(problems).toEqual([expect.objectContaining({ level: 'error', file: 'widgets/todo/index.html' })]);
    expect(problems[0]!.message).toBe(`https://cdn.jsdelivr.net${CLASSIC} could not be had from its code host, so the tile is shown without it: the code host sent it elsewhere`);
    expect((problems[0] as { messageSaid?: { code: string } }).messageSaid?.code).toBe('problem.library_not_had');
  });

  it('a host that is down: the tile is shown without it at once, its problems say so, and it is not asked again for a while', async () => {
    const closed = await freePort();
    const look = lookup();
    const w = await start({ port: closed, look });
    await upload(w, 'alice', pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`, `https://cdn.jsdelivr.net/npm/missing@1.0.0/x.js`));
    const started = Date.now();
    expect((await mirror(w, CLASSIC)).status).toBe(404);
    expect(Date.now() - started).toBeLessThan(1000);
    const board = await w.api('GET', '/api/board', { as: 'alice' });
    const problems = libraryProblems(board.body.problems);
    expect(problems.map((p) => p.level)).toEqual(['warning', 'warning']);
    expect(problems[0]!.message).toContain('the code host could not be reached; the server tries again later');
    const before = look.asked.get('jsdelivr.test');
    await w.api('GET', '/api/board', { as: 'alice' });
    await w.hub.context.libraries.settled();
    expect(look.asked.get('jsdelivr.test')).toBe(before);
  });

  it('a page\'s address the hub does not serve, and one put together while the page runs, are told', async () => {
    const w = await start();
    await upload(
      w,
      'alice',
      `<!doctype html><script src="https://cdn.jsdelivr.net/npm/chart.js@4"></script><script>const u = "https://" + "cdn.jsdelivr.net/npm/x@1.0.0/x.js";</script>`,
    );
    const problems = libraryProblems((await w.api('GET', '/api/check', { token: 'alice' })).body.problems);
    expect(problems.map((p) => [p.level, p.message])).toEqual([
      ['error', 'https://cdn.jsdelivr.net/npm/chart.js@4 is not given to the tile: it names no exact version; write the version out, as in chart.js@4.4.1'],
      [
        'warning',
        "cdn.jsdelivr.net stands in the page without https:// before it: an address a script puts together while it runs is not given to the tile and is refused by its policy, so write each script's whole address in the page",
      ],
    ]);
    expect(standIn!.requests.length).toBe(0);
  });
});

describe('every bound', () => {
  const scripts = ['/npm/a@1.0.0/a.js', '/npm/b@1.0.0/b.js', '/npm/c@1.0.0/c.js'];
  const naming = pageNaming(...scripts.map((s) => `https://cdn.jsdelivr.net${s}`));
  const serveAll = () => scripts.forEach((s) => standIn!.answers.set(s, `window.x = "${s}";`));

  it('one file: no larger than its bound', async () => {
    const w = await start({ bounds: { fileBytes: 100 } });
    standIn!.answers.set(CLASSIC, 'x'.repeat(101));
    await upload(w, 'alice', pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`));
    expect((await mirror(w, CLASSIC)).status).toBe(404);
    const problems = libraryProblems((await w.api('GET', '/api/check', { token: 'alice' })).body.problems);
    expect(problems[0]!.message).toMatch(/: it is larger than 0 MB$/);
  });

  it('one account: what its names reach', async () => {
    const w = await start({ bounds: { accountFiles: 2 } });
    serveAll();
    await upload(w, 'alice', naming);
    expect(scripts.map(requested)).toEqual([1, 1, 0]);
    const problems = libraryProblems((await w.api('GET', '/api/board', { as: 'alice' })).body.problems);
    expect(problems.map((p) => p.message)).toEqual([`https://cdn.jsdelivr.net${scripts[2]} is not fetched for now, so the tile is shown without it: this account's tiles already name as much as the server keeps for one account (64 MB)`]);
    expect(w.log).toContain('library.bound account account=@alice');
  });

  it('one account: what a day fetches for it, in files and in bytes', async () => {
    const w = await start({ bounds: { dayFetches: 1 } });
    serveAll();
    await upload(w, 'alice', naming);
    expect(scripts.map(requested)).toEqual([1, 0, 0]);
    expect(libraryProblems((await w.api('GET', '/api/board', { as: 'alice' })).body.problems).map((p) => p.message.split(': ').at(-1))).toEqual([
      "this account's tiles had as much fetched today as a day allows; the server goes on tomorrow",
      "this account's tiles had as much fetched today as a day allows; the server goes on tomorrow",
    ]);
    // Another account has a day of its own.
    await upload(w, 'bob', pageNaming(`https://cdn.jsdelivr.net${scripts[1]}`));
    expect(requested(scripts[1]!)).toBe(1);
    // Bytes are counted as they arrive: once a day's bytes are met, nothing more is claimed.
    await restart();
    const bytes = await start({ bounds: { dayBytes: 10 } });
    serveAll();
    await upload(bytes, 'alice', pageNaming(`https://cdn.jsdelivr.net${scripts[0]}`));
    await upload(bytes, 'alice', naming);
    expect(scripts.map(requested)).toEqual([1, 0, 0]);
  });

  it('the whole hub: what a day fetches and what it keeps', async () => {
    const w = await start({ bounds: { hubDayFetches: 2 } });
    serveAll();
    await upload(w, 'alice', pageNaming(`https://cdn.jsdelivr.net${scripts[0]}`));
    await upload(w, 'bob', pageNaming(`https://cdn.jsdelivr.net${scripts[1]}`, `https://cdn.jsdelivr.net${scripts[2]}`));
    expect(scripts.map(requested)).toEqual([1, 1, 0]);
    expect(libraryProblems((await w.api('GET', '/api/board', { as: 'bob' })).body.problems).map((p) => p.message.split(': ').at(-1))).toEqual([
      'the server fetched as much today as it does in a day; it goes on tomorrow',
    ]);
    await restart();
    const kept = await start({ bounds: { hubFiles: 1 } });
    serveAll();
    await upload(kept, 'alice', pageNaming(`https://cdn.jsdelivr.net${scripts[0]}`));
    await upload(kept, 'bob', pageNaming(`https://cdn.jsdelivr.net${scripts[1]}`));
    expect(scripts.map(requested)).toEqual([1, 0, 0]);
    expect(libraryProblems((await kept.api('GET', '/api/board', { as: 'bob' })).body.problems).map((p) => p.message.split(': ').at(-1))).toEqual([
      "the server keeps as much of tiles' libraries as it may",
    ]);
  });

  it('what one view may name, and the requests that may wait', async () => {
    const w = await start({ bounds: { viewPaths: 2, waiters: 0 } });
    serveAll();
    await upload(w, 'alice', naming);
    expect(w.hub.context.server!.db.prepare(`SELECT COUNT(*) AS n FROM tile_library_names WHERE user_id = '${idFor('alice')}'`).get()).toEqual({ n: 2 });
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    standIn!.answers.set(CLASSIC, (_req, res) => void held.then(() => res.writeHead(200).end('1')));
    await w.api('PUT', '/api/workspace/snapshot/published', { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`) }) } });
    const res = await mirror(w, CLASSIC);
    expect([res.status, res.headers.get('retry-after')]).toEqual([503, '5']);
    release();
    await w.hub.context.libraries.settled();
  });

  it('the mirror\'s requests per client address', async () => {
    const w = await start();
    let last = 0;
    for (let i = 0; i < 1201; i++) last = (await mirror(w, '/npm/none@1.0.0/x.js')).status;
    expect(last).toBe(429);
  });
});

describe('TILE_LIBRARIES=direct leaves the libraries to the browser', () => {
  it('the policy names the two hosts, the page goes as it is, the mirror serves nothing, and nothing is read or fetched', async () => {
    const w = await start({ direct: true });
    const html = pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`);
    await upload(w, 'alice', html);
    const board = await w.api('GET', '/api/board', { as: 'alice' });
    expect(libraryProblems(board.body.problems)).toEqual([]);
    const doc = await w.hub.widgetApp.request(board.body.widgets.todo.url);
    expect(doc.headers.get('content-security-policy')).toBe(
      "default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; style-src 'unsafe-inline'; img-src data: blob: http://localhost:4401/f/; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors http://localhost:4400; sandbox allow-scripts allow-forms",
    );
    expect(await doc.text()).toContain(`<script src="https://cdn.jsdelivr.net${CLASSIC}"></script>`);
    expect((await mirror(w, CLASSIC)).status).toBe(404);
    expect(standIn!.requests.length).toBe(0);
    expect(w.hub.context.server!.db.prepare('SELECT (SELECT COUNT(*) FROM tile_library_names) + (SELECT COUNT(*) FROM tile_library_views) AS n').get()).toEqual({ n: 0 });
  });
});

describe('local mode', () => {
  it('the folder\'s pages name what the hub fetches, in a file of its own, and are sent with the tiles\' origin', async () => {
    standIn = await galleryStandIn(NAMES);
    standIn.answers.set(CLASSIC, 'window.Chart = 1;');
    const workspace = await copyFixture();
    fs.writeFileSync(path.join(workspace, 'widgets', 'todo', 'index.html'), pageNaming(`https://cdn.jsdelivr.net${CLASSIC}`));
    const dataDir = await tempDir('hub-libraries-local-');
    const hub = createHub(testConfig(workspace, dataDir), { libraryFetch: fetchFrom(standIn.port, standIn.ca), log: () => {} });
    try {
      const board = await hub.shellApp.request(`${BASE}/api/board`);
      expect(board.status).toBe(200);
      await hub.context.libraries.settled();
      expect(requested(CLASSIC)).toBe(1);
      const doc = await hub.widgetApp.request(`${WIDGETS}/w/local/todo/`);
      expect(await doc.text()).toContain(`<script src="${WIDGETS}${CLASSIC}"></script>`);
      expect(await (await hub.widgetApp.request(`${WIDGETS}${CLASSIC}`)).text()).toBe('window.Chart = 1;');
      expect(fs.existsSync(path.join(dataDir, 'tile-libraries.sqlite'))).toBe(true);
    } finally {
      await hub.close();
    }
  });

  it('a file of the folder at another version is refused and left as it is', async () => {
    const dataDir = await tempDir('hub-libraries-version-');
    const other = new Database(path.join(dataDir, 'tile-libraries.sqlite'));
    other.exec('CREATE TABLE tile_library_files (path TEXT PRIMARY KEY); PRAGMA user_version = 1;');
    other.close();
    expect(() => openLocalLibraryDb(dataDir)).toThrow('tile-libraries.sqlite has schema version 1, older than this hub reads (2 and later); nothing in it was changed. Move it out of the data folder, and the hub starts with a new one');
    const kept = new Database(path.join(dataDir, 'tile-libraries.sqlite'));
    expect(kept.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
    expect(kept.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([{ name: 'tile_library_files' }]);
    kept.close();
    // A new file is made at the file's own version, and opened again as it is.
    const fresh = await tempDir('hub-libraries-version-');
    openLocalLibraryDb(fresh).close();
    const again = openLocalLibraryDb(fresh);
    expect(again.prepare('PRAGMA user_version').get()).toEqual({ user_version: 2 });
    again.close();
  });
});
