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
// What the walk really shows. Every address below is asked with its parameters made up (`x`), as nobody
// and with a session: that reaches each address's refusals (400, 403, 404). It reaches a real answer
// (200) only for the addresses in REAL below, one or more for each kind of answer that only a real
// address opens. So a pull request that adds an address adds it to ADDRESSES, and one that adds a kind
// of answer (a document, a file, a page) adds its real address to REAL.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { aMessage } from '../support/account-file.ts';
import { boardFiles, publish, shownTo } from '../support/board.ts';
import { builtPage } from '../support/built-page.ts';
import { idFor } from '../support/numbers.ts';
import { plainPicture } from '../support/pictures.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
/** Every address that can be asked for, with `x` for what is made up of it: the page's and the tiles'. */
const ADDRESSES = {
  shell: `/api/x /api/admin/x /api/admin/accounts /api/admin/accounts/x /api/admin/accounts/x/deletion /api/admin/new-accounts /api/admin/workspace-removals/x
    /api/agents /api/agents/x/check /api/agents/models /api/asks /api/asks/x/x/people /api/assets /api/board /api/channels /api/chat /api/chat/tiles
    /api/chat/uploads /api/check /api/codes /api/codes/x /api/codes/current /api/connector/refresh-status /api/connector/tiles
    /api/connector/tiles/x/files /api/connector/triggers /api/connectors /api/connectors/x/tiles/x /api/connects /api/data/x /api/db
    /api/db/assistant-grants /api/events /api/explore /api/files /api/gallery/x /api/gallery/ideas /api/health /api/history /api/imprint
    /api/intakes/x /api/invites/x /api/jobs /api/kept /api/library /api/library/x /api/library/prepared/x /api/library/standing/x
    /api/library/updates/x /api/lists /api/me /api/me/address /api/me/address/x /api/me/ask-stops /api/me/embed-hosts /api/me/identities
    /api/me/page /api/me/people /api/me/storage /api/me/workspace /api/me/workspace/left /api/notes/shown /api/notes/wishes /api/notices /api/now
    /api/onboarding /api/page-accounts /api/pages/x /api/pages/x/data/x /api/pages/x/events /api/passkeys /api/password-reset
    /api/password-resets/x /api/people/x/x /api/playbooks /api/privacy /api/probe/x /api/probe/x/away /api/projects /api/projects/x/settings
    /api/proposed /api/proposed/x /api/provisioner /api/provisioner/x /api/public/x /api/public/x/events /api/publish/x /api/push-addresses
    /api/push/x /api/routines /api/rules /api/scripts/x /api/secrets /api/shared /api/shared/x/x/data /api/shares /api/shares/log /api/shown-notes
    /api/signin/oidc/x/callback /api/signin/options /api/signup /api/signup/x /api/signup/handle /api/signup/identity /api/sources /api/terms
    /api/widgets/x/history /api/widgets/x/contents /api/workspace/agent-access /api/workspace/arrange /api/workspace/asks
    /api/workspace/asks/people/x/x /api/workspace/asks/people/x /api/workspace/checks/x/probe /api/workspace/files /api/workspace/handover
    /api/workspace/offers /api/workspace/projects /api/workspace/publish/x /api/workspace/refresh-status /api/workspace/secrets
    /api/workspace/shared-with-me /api/workspace/shares /api/workspace/shown-notes /api/workspace/sites /api/workspace/tile-runs
    /api/workspace/triggers /api/workspace/uploads/x /index.html /manifest.webmanifest /p/x /x`.split(/\s+/),
  widgets: `/x /a/x/x /ajax/libs/x /f/x /gh/x /l/x /l/x/ /npm/x /p/x /p/x/ /probe/x /s/x /s/x/ /site/x /site/x/x/x/x /site/x/x/x/x/x
    /sites/x /sites/x/x /sites/x/x/x /v/x /v/x/ /w/x/x /w/x/x/`.split(/\s+/),
};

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
  const bundle = Buffer.from(`console.log("the page");\n`.repeat(400));
  const dist = await builtPage({
    'assets/index-abc123.js': bundle,
    'assets/index-abc123.js.br': zlib.brotliCompressSync(bundle),
    'assets/index-abc123.js.gz': zlib.gzipSync(bundle),
    'favicon.svg': `<svg xmlns="http://www.w3.org/2000/svg">${'<g/>'.repeat(300)}</svg>`,
  });
  // `hybrid`, so that the paths of a workspace of one's own answer for real too; passkeys on, so that
  // the passkeys' do.
  world = await createWorld({ env: { SHELL_DIST_DIR: dist, WORKSPACE_MODE: 'hybrid', PASSKEYS: 'on' } });
  await world.addUsers('alice', 'bob');
  await publish(world, 'alice', boardFiles({ 'widgets/todo/index.html': PAGE }));
  const board = (await world.api('GET', '/api/board?view=published', { as: 'alice' })).body;
  const publicToken = ((await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).body.url as string).split('/p/')[1]!;
  expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
  expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view', page: true } })).status).toBe(200);
  const onPage = (await world.api('GET', '/api/pages/alice')).body;
  const publicDoc = (await world.api('GET', `/api/public/${publicToken}`)).body.url as string;
  REAL.widgets['a widget document: the owner\'s (/w/)']!.push(new URL(board.widgets.todo.url).pathname + new URL(board.widgets.todo.url).search);
  REAL.widgets['a widget document: shared (/s/)']!.push(new URL((await shownTo(world, 'bob', '@alice/todo')).url).pathname);
  REAL.widgets['a widget document: a public link\'s (/p/)']!.push(new URL(publicDoc).pathname);
  REAL.widgets['a widget document: on a page (/v/)']!.push(new URL(onPage.widgets.todo.url).pathname);
  // A picture given to the tile, at the address each kind of viewer's document names, and
  // a file of the chat at the address the chat gives its session.
  const chart = await plainPicture();
  const given = (bytes: Buffer, headers: Record<string, string>) =>
    world.api('POST', '/api/workspace/files', { token: 'alice', raw: bytes as never, headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.length), ...headers } });
  expect((await given(chart, { 'x-file-name': 'chart.png', 'x-file-widget': 'todo', 'x-file-key': 'chart' })).status).toBe(201);
  const file = await given(Buffer.from('a,b\n1,2\n'), { 'x-file-name': 'week.csv' });
  expect(file.status).toBe(201);
  const pictureOf = async (url: string) => {
    const html = await (await world.widget(url)).text();
    const map = JSON.parse(/"pictures":(\{[^}]*\})/.exec(html)![1]!) as Record<string, string>;
    return new URL(map.chart!).pathname;
  };
  const board2 = (await world.api('GET', '/api/board?view=published', { as: 'alice' })).body;
  REAL.widgets['a given picture: its owner\'s (/f/)']!.push(await pictureOf(board2.widgets.todo.url));
  REAL.widgets['a given picture: a viewer\'s of a shared tile (/f/)']!.push(await pictureOf(REAL.widgets['a widget document: shared (/s/)']![0]!));
  REAL.widgets['a given picture: a page\'s visitor\'s (/f/)']!.push(await pictureOf((await world.api('GET', '/api/pages/alice')).body.widgets.todo.url));
  REAL.widgets['a given picture: a public link\'s (/f/)']!.push(await pictureOf((await world.api('GET', `/api/public/${publicToken}`)).body.url));
  world.file('alice').keep(null, aMessage(`Here: ${file.body.ref}`));
  const chat = (await world.api('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body;
  const download = chat.messages.flatMap((m: { files?: { id: string; url: string | null }[] }) => m.files ?? []).find((f: { id: string }) => f.id === file.body.id);
  REAL.widgets['a given file: a download of the chat (/f/)']!.push(new URL(download.url).pathname);
  // A script the hub keeps, as a fetch leaves it (tile-libraries.ts): its bytes by their hash, its
  // row, and an account that names it (what no account that is neither suspended nor being deleted
  // names is not served).
  const script = Buffer.from(`window.chart = 1;\n`.repeat(200));
  const sha256 = createHash('sha256').update(script).digest('hex');
  const scriptPath = '/npm/chart.js@4.4.1/dist/chart.umd.min.js';
  fs.mkdirSync(path.join(world.dataDir, 'tile-libraries'), { recursive: true });
  fs.writeFileSync(path.join(world.dataDir, 'tile-libraries', sha256), script);
  world.db.prepare("INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES (?, 'kept', ?, ?, '', ?, 0)").run(scriptPath, script.length, sha256, Date.now());
  world.db.prepare(`INSERT INTO tile_library_names (user_id, view, path, named_at) VALUES ('${idFor('alice')}', 'published', ?, ?)`).run(scriptPath, Date.now());
  REAL.widgets['a script of a tile\'s library (/npm/)']!.push(scriptPath);
  REAL.shell['the page (board)']!.push('/');
  REAL.shell['the page (an account\'s page)']!.push('/alice');
  REAL.shell['the page (a public link)']!.push(`/p/${publicToken}`);
  REAL.shell['the page (a route of the board)']!.push('/settings');
  REAL.shell['a file of the build under /assets/']!.push('/assets/index-abc123.js');
  REAL.shell['another file of the build']!.push('/favicon.svg');
  REAL.shell['a person\'s passkeys']!.push('/api/passkeys');
});

interface Seen {
  where: string;
  status: number;
  cache: string | null;
  encoding: string | null;
  type: string | null;
}

/** Each path asked as nobody and as alice, with every encoding offered; a stream is closed after its headers. */
async function walk(name: 'shell' | 'widgets'): Promise<Seen[]> {
  const seen: Seen[] = [];
  for (const address of new Set([...ADDRESSES[name], ...realOf(name)])) {
    for (const as of [undefined, 'alice']) {
      const controller = new AbortController();
      const asked = { headers: { 'accept-encoding': ENCODINGS }, signal: controller.signal };
      const res = await (name === 'shell' ? world.request('GET', address, { ...asked, as }) : world.widget(address, asked));
      seen.push({ where: `${name} GET ${address}${as ? ` as ${as}` : ''}`, status: res.status, cache: res.headers.get('cache-control'), encoding: res.headers.get('content-encoding'), type: res.headers.get('content-type') });
      controller.abort();
      await res.body?.cancel().catch(() => {});
    }
  }
  return seen;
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
        const res = await world.widget(`${address}${query}`, { headers: { 'accept-encoding': ENCODINGS } });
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
