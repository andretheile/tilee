// What a cache may keep and what is compressed, walked over every route of both origins:
//
// - What a cache may keep: an answer that may differ by who asks (a session, a sealed address, an
//   account's own address) carries `private` or `no-store`, so that no shared cache keeps anything an
//   account may no longer see. Only the files of the page's build, a public site's files and the
//   scripts of a tile's library (an exact version of a public package), the same for everyone, may go
//   without.
// - What is never compressed: every answer under /api/, the page's HTML, every event stream, and
//   everything else but a file of the page's build and a widget document.
//
// What the walk really shows. Every GET route of both apps is asked with its parameters made up
// (`x`), as nobody and with a session: that reaches each route's refusals (400, 403, 404), and a route
// added later is walked that way by itself. It reaches a route's real answer (200) only for the
// addresses in REAL below, one or more for each kind of answer that only a real address opens. So a
// pull request that adds such a kind (a document, a file, a page) adds its real address to REAL;
// without it, this test sees only that route's refusals.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as zlib from 'node:zlib';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boardFiles, idFor, removeTempDirs, tempDir } from './helpers.ts';
import { BASE, createWorld, type World } from './world.ts';

afterAll(removeTempDirs);

let world: World;
const WIDGETS = 'http://localhost:4401';
/**
 * The real addresses, per kind of answer: each kind must answer 200 at them (the first test), and is
 * then judged with the routes. Later pull requests add their kinds here, filled in `beforeAll`.
 */
const REAL: { shell: Record<string, string[]>; widgets: Record<string, string[]> } = {
  shell: {
    // The page's HTML at each kind of address it is opened at.
    'the page (board)': [],
    'the page (an account\'s page)': [],
    'the page (a public link)': [],
    'the page (a route of the board)': [],
    'a file of the build under /assets/': [],
    'another file of the build': [],
    // A person's passkeys, answered for real only where passkeys are on (this world has them on).
    'a person\'s passkeys': [],
  },
  widgets: {
    'a widget document: the owner\'s (/w/)': [],
    'a widget document: shared (/s/)': [],
    'a widget document: a public link\'s (/p/)': [],
    'a widget document: on a page (/v/)': [],
    // The `/f/` addresses, one for each kind they serve, judged below (`givenPicture`, `givenDownload`).
    'a given picture: its owner\'s (/f/)': [],
    'a given picture: a viewer\'s of a shared tile (/f/)': [],
    'a given picture: a page\'s visitor\'s (/f/)': [],
    'a given picture: a public link\'s (/f/)': [],
    'a given file: a download of the chat (/f/)': [],
    // A script of a tile's library, kept by the hub, at the code host's path.
    'a script of a tile\'s library (/npm/)': [],
  },
};
const realOf = (name: 'shell' | 'widgets') => Object.values(REAL[name]).flat();
const ENCODINGS = 'zstd, br, gzip';

const PAGE = `<!doctype html><p>${'A widget that is long enough to be worth compressing. '.repeat(40)}</p>`;

beforeAll(async () => {
  const dist = await tempDir('hub-caching-dist-');
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  const bundle = `console.log("the page");\n`.repeat(400);
  fs.writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), bundle);
  fs.writeFileSync(path.join(dist, 'assets', 'index-abc123.js.br'), zlib.brotliCompressSync(Buffer.from(bundle)));
  fs.writeFileSync(path.join(dist, 'assets', 'index-abc123.js.gz'), zlib.gzipSync(Buffer.from(bundle)));
  fs.writeFileSync(path.join(dist, 'favicon.svg'), `<svg xmlns="http://www.w3.org/2000/svg">${'<g/>'.repeat(300)}</svg>`);
  fs.writeFileSync(path.join(dist, 'index.html'), `<!doctype html><html><head><title>Tilee</title></head><body>${'<div></div>'.repeat(200)}</body></html>`);
  // `hybrid`, so that the paths of a workspace of one's own answer for real too; passkeys on, so that
  // the passkeys' do.
  world = await createWorld({ config: { pages: true, shellDistDir: dist, workspaceMode: 'hybrid', passkeys: { algorithms: ['ES256', 'EdDSA'] } } });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  for (const kind of ['published', 'draft']) {
    const put = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': PAGE }) } });
    expect(put.status).toBe(200);
  }
  const board = (await world.api('GET', '/api/board?view=published', { as: 'alice' })).body;
  const publicToken = ((await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).body.url as string).split('/p/')[1]!;
  expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
  expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view', page: true } })).status).toBe(200);
  const onPage = (await world.api('GET', '/api/pages/alice')).body;
  const sealer = world.hub.context.server!.sealer;
  const publicDoc = (await world.api('GET', `/api/public/${publicToken}`)).body.url as string;
  REAL.widgets['a widget document: the owner\'s (/w/)']!.push(new URL(board.widgets.todo.url).pathname + new URL(board.widgets.todo.url).search);
  REAL.widgets['a widget document: shared (/s/)']!.push(`/s/${sealer.seal('shared', { o: idFor('alice'), w: 'todo', u: idFor('bob') })}/`);
  REAL.widgets['a widget document: a public link\'s (/p/)']!.push(new URL(publicDoc).pathname);
  REAL.widgets['a widget document: on a page (/v/)']!.push(new URL(onPage.widgets.todo.url).pathname);
  // A picture given to the tile, at the address each kind of viewer's document names, and
  // a file of the chat at the address the chat gives its session.
  const chart = await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 30, g: 120, b: 200 } } }).png().toBuffer();
  const given = (bytes: Buffer, headers: Record<string, string>) =>
    world.api('POST', '/api/workspace/files', { token: 'alice', raw: bytes, headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.length), ...headers } });
  expect((await given(chart, { 'x-file-name': 'chart.png', 'x-file-widget': 'todo', 'x-file-key': 'chart' })).status).toBe(201);
  const file = await given(Buffer.from('a,b\n1,2\n'), { 'x-file-name': 'week.csv' });
  expect(file.status).toBe(201);
  const pictureOf = async (url: string) => {
    const html = await (await world.hub.widgetApp.request(url.startsWith('http') ? url : `${WIDGETS}${url}`)).text();
    const map = JSON.parse(/"pictures":(\{[^}]*\})/.exec(html)![1]!) as Record<string, string>;
    return new URL(map.chart!).pathname;
  };
  const board2 = (await world.api('GET', '/api/board?view=published', { as: 'alice' })).body;
  REAL.widgets['a given picture: its owner\'s (/f/)']!.push(await pictureOf(board2.widgets.todo.url));
  REAL.widgets['a given picture: a viewer\'s of a shared tile (/f/)']!.push(await pictureOf(REAL.widgets['a widget document: shared (/s/)']![0]!));
  REAL.widgets['a given picture: a page\'s visitor\'s (/f/)']!.push(await pictureOf((await world.api('GET', '/api/pages/alice')).body.widgets.todo.url));
  REAL.widgets['a given picture: a public link\'s (/f/)']!.push(await pictureOf((await world.api('GET', `/api/public/${publicToken}`)).body.url));
  world.hub.context
    .server!.db.prepare('INSERT INTO chat_messages (id, user_id, conversation, role, text, at, run) VALUES (?, ?, ?, ?, ?, ?, NULL)')
    .run('msg-c105-file', idFor('alice'), 'assistant', 'agent', `Here: ${file.body.ref}`, new Date().toISOString());
  const chat = (await world.api('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body;
  const download = chat.messages.flatMap((m: { files?: { id: string; url: string | null }[] }) => m.files ?? []).find((f: { id: string }) => f.id === file.body.id);
  REAL.widgets['a given file: a download of the chat (/f/)']!.push(new URL(download.url).pathname);
  // A script the hub keeps, as a fetch leaves it (tile-libraries.ts): its bytes by their hash, its
  // row, and an account that names it (what no account that is neither suspended nor being deleted
  // names is not served).
  const script = Buffer.from(`window.chart = 1;\n`.repeat(200));
  const sha256 = createHash('sha256').update(script).digest('hex');
  const scriptPath = '/npm/chart.js@4.4.1/dist/chart.umd.min.js';
  fs.mkdirSync(path.join(world.hub.config.dataDir, 'tile-libraries'), { recursive: true });
  fs.writeFileSync(path.join(world.hub.config.dataDir, 'tile-libraries', sha256), script);
  world.hub.context.server!.db.prepare("INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES (?, 'kept', ?, ?, '', ?, 0)").run(scriptPath, script.length, sha256, Date.now());
  world.hub.context.server!.db.prepare(`INSERT INTO tile_library_names (user_id, view, path, named_at) VALUES ('${idFor('alice')}', 'published', ?, ?)`).run(scriptPath, Date.now());
  REAL.widgets['a script of a tile\'s library (/npm/)']!.push(scriptPath);
  REAL.shell['the page (board)']!.push('/');
  REAL.shell['the page (an account\'s page)']!.push('/alice');
  REAL.shell['the page (a public link)']!.push(`/p/${publicToken}`);
  REAL.shell['the page (a route of the board)']!.push('/settings');
  REAL.shell['a file of the build under /assets/']!.push('/assets/index-abc123.js');
  REAL.shell['another file of the build']!.push('/favicon.svg');
  REAL.shell['a person\'s passkeys']!.push('/api/passkeys');
});

/** A route's path with its parameters filled in. */
const concrete = (route: string) => route.replace(/:[A-Za-z_]+(\{[^}]*\})?/g, 'x').replace(/\*/g, 'x');

/** Every GET path of an app's routes, filled in, and the real addresses. */
function pathsOf(app: { routes: { method: string; path: string }[] }, extra: string[]): string[] {
  const out = new Set<string>();
  for (const route of app.routes) {
    if (route.method !== 'GET' && route.method !== 'ALL') continue;
    const p = concrete(route.path);
    out.add(p.startsWith('/') ? p : `/${p}`);
  }
  for (const p of extra) out.add(p);
  return [...out].sort();
}

interface Seen {
  where: string;
  status: number;
  cache: string | null;
  encoding: string | null;
  type: string | null;
}

/** Each path asked as nobody and as alice, with every encoding offered; a stream is closed after its headers. */
async function walk(name: 'shell' | 'widgets'): Promise<Seen[]> {
  const app = name === 'shell' ? world.hub.shellApp : world.hub.widgetApp;
  const base = name === 'shell' ? BASE : WIDGETS;
  const seen: Seen[] = [];
  for (const p of pathsOf(app as never, [...realOf(name), ...(name === 'shell' ? ['/index.html'] : [])])) {
    for (const as of [undefined, 'alice'] as const) {
      const controller = new AbortController();
      const headers: Record<string, string> = { 'accept-encoding': ENCODINGS };
      if (as && name === 'shell') headers.cookie = (await sessionCookie(as)) ?? '';
      const res = await app.request(`${base}${p}`, { headers, signal: controller.signal });
      seen.push({ where: `${name} GET ${p}${as ? ` as ${as}` : ''}`, status: res.status, cache: res.headers.get('cache-control'), encoding: res.headers.get('content-encoding'), type: res.headers.get('content-type') });
      controller.abort();
      await res.body?.cancel().catch(() => {});
    }
  }
  return seen;
}

const cookies = new Map<string, string>();
async function sessionCookie(handle: string): Promise<string | undefined> {
  if (!cookies.has(handle)) {
    const { sessionCookieName } = await import('../src/auth.ts');
    cookies.set(handle, `${sessionCookieName(world.hub.config)}=${world.hub.context.server!.accounts.createSession(idFor(handle))}`);
  }
  return cookies.get(handle);
}

/** A file of the page's build, or the web app manifest: the same for everyone (not the page's HTML). */
const buildFile = (s: Seen) => /^shell GET \/(assets\/[^ ]+|favicon\.svg|manifest\.webmanifest)( as \w+)?$/.test(s.where) && s.status === 200;
/** A widget document as served: the owner's, a shared one, a public link's, a page's. */
const widgetDocument = (s: Seen) => /^widgets GET \/[wspvl]\//.test(s.where) && s.status === 200 && (s.type ?? '').startsWith('text/html');
/** A picture given to a tile, at an address that names it and its viewer (it never changes what it answers). */
const givenPicture = (s: Seen) => /^widgets GET \/f\/[A-Za-z0-9_-]+$/.test(s.where.replace(/ as \w+$/, '')) && s.status === 200 && (s.type ?? '').startsWith('image/');
/** A file of the chat, a download. */
const givenDownload = (s: Seen) => /^widgets GET \/f\//.test(s.where) && s.status === 200 && s.type === 'application/octet-stream';
/** A public site's file: the same for everyone, gone at once from the hub when its tile leaves the page. */
const publicSite = (s: Seen) => /^widgets GET \/sites\//.test(s.where) && (s.status === 200 || s.status === 304);
/** A script of a tile's library, an exact version of a public package, the same for everyone and for good. */
const libraryScript = (s: Seen) => /^widgets GET \/(npm|gh|ajax\/libs)\//.test(s.where) && s.status === 200 && s.type === 'text/javascript; charset=utf-8';

describe('every route of both origins', () => {
  it('walks every route with made-up parameters, and every kind of REAL at its real address, which answers 200', async () => {
    const seen = [...(await walk('shell')), ...(await walk('widgets'))];
    // A name that nobody has is refused as any other, and is no fault of the hub.
    expect(seen.filter((s) => s.status >= 500).map((s) => `${s.where} → ${s.status}`)).toEqual([]);
    for (const name of ['shell', 'widgets'] as const) {
      for (const [kind, addresses] of Object.entries(REAL[name])) {
        expect(addresses.length, kind).toBeGreaterThan(0);
        for (const address of addresses) {
          const answers = seen.filter((s) => s.where.startsWith(`${name} GET ${address}`));
          expect(answers.map((s) => s.status), `${kind}: ${address}`).toContain(200);
        }
      }
    }
    expect(seen.filter(widgetDocument).length).toBeGreaterThanOrEqual(4);
    expect(seen.filter(buildFile).length).toBeGreaterThanOrEqual(2);
    // The path of a workspace of one's own is among the routes, answered for real to a session.
    const workspace = seen.find((s) => s.where === 'shell GET /api/me/workspace as alice');
    expect(workspace?.status).toBe(200);
    expect(workspace?.cache).toBe('no-store');
    // The list of a person's passkeys: real for a session, and kept by no cache.
    const passkeys = seen.find((s) => s.where === 'shell GET /api/passkeys as alice');
    expect(passkeys?.status).toBe(200);
    expect(passkeys?.cache).toBe('no-store');
    expect(seen.length).toBeGreaterThan(200);
  });

  it('no answer that may differ by who asks can be kept by a shared cache: each has private or no-store, but the build\'s files, a public site\'s and a tile library\'s scripts', async () => {
    const seen = [...(await walk('shell')), ...(await walk('widgets'))];
    const open = seen.filter((s) => !buildFile(s) && !publicSite(s) && !libraryScript(s) && !/\b(private|no-store)\b/.test(s.cache ?? ''));
    expect(open.map((s) => `${s.where} → ${s.status} ${s.cache ?? '(no Cache-Control)'}`)).toEqual([]);
    // A library's script is kept by any cache for a year, as its exact version allows.
    const scripts = seen.filter(libraryScript);
    expect(scripts.length).toBe(2);
    for (const s of scripts) expect(s.cache, s.where).toBe('public, max-age=31536000, immutable');
    // A widget document of every kind is kept by the browser that asked only, and asked again before use.
    for (const s of seen.filter(widgetDocument).filter((d) => !/^widgets GET \/l\//.test(d.where))) expect(s.cache, s.where).toBe('private, no-cache');
    // A given picture is kept by its viewer's browser for good (its address names it, and
    // what it answers never changes), a download by nobody.
    const pictures = seen.filter(givenPicture);
    expect(pictures.length).toBeGreaterThanOrEqual(8);
    for (const s of pictures) expect(s.cache, s.where).toBe('private, max-age=31536000, immutable');
    const downloads = seen.filter(givenDownload);
    expect(downloads.length).toBeGreaterThanOrEqual(2);
    for (const s of downloads) expect(s.cache, s.where).toBe('no-store');
  });

  it('an address of a given file with a query is none (404, kept by nobody), whatever it would have answered', async () => {
    const addresses = Object.entries(REAL.widgets).filter(([kind]) => kind.startsWith('a given ')).flatMap(([, list]) => list);
    expect(addresses.length).toBe(5);
    for (const address of addresses) {
      for (const query of ['?v=2', '?', '?x=1&y=2']) {
        const res = await world.hub.widgetApp.request(`${WIDGETS}${address}${query}`, { headers: { 'accept-encoding': ENCODINGS } });
        expect([res.status, res.headers.get('cache-control'), res.headers.get('content-encoding')], `${address}${query}`).toEqual([404, 'no-store', null]);
      }
    }
  });

  it('nothing is compressed but a file of the build and a widget document: no /api/ answer, no page HTML, no event stream, no refusal', async () => {
    const seen = [...(await walk('shell')), ...(await walk('widgets'))];
    const compressed = seen.filter((s) => s.encoding !== null && !buildFile(s) && !widgetDocument(s));
    expect(compressed.map((s) => `${s.where} → ${s.status} ${s.encoding}`)).toEqual([]);
    // What is compressed, is: the documents and the bundle, with the encoding offered.
    expect(seen.filter((s) => widgetDocument(s) && s.encoding !== null).length).toBeGreaterThanOrEqual(4);
    expect(seen.find((s) => s.where.startsWith('shell GET /assets/index-abc123.js'))?.encoding).not.toBeNull();
    // The event streams are among those walked, and none is compressed.
    const streams = seen.filter((s) => (s.type ?? '').startsWith('text/event-stream'));
    expect(streams.length).toBeGreaterThan(0);
    for (const s of streams) expect(s.encoding, s.where).toBeNull();
    // The page's HTML, for nobody and for a session, at each of its addresses.
    const html = seen.filter((x) => /^shell GET \/(|alice|p\/[^ ]+|settings)( as \w+)?$/.test(x.where) && x.status === 200);
    expect(html.length).toBeGreaterThanOrEqual(8);
    for (const s of html) {
      expect(s.type, s.where).toMatch(/^text\/html/);
      expect(s.encoding, s.where).toBeNull();
      expect(s.cache, s.where).toBe('no-store');
    }
  });
});
