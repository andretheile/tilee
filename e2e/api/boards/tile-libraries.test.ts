// A script that a tile loads from a host of code comes from the server: it fetches each one once, with nothing
// of the person who looks, and gives it from the tiles' origin, where it can be a script and nothing else.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { at, CHART, codeHosts, MODULE, PART, THREE } from '../support/code-hosts.ts';
import { tempDir } from '../support/folders.ts';
import { createLocalWorld } from '../support/local-world.ts';
import { pageWith, TileLibraries } from '../support/tile-libraries.ts';
import { closeWorlds } from '../support/world.ts';

let tiles: TileLibraries | null = null;
afterEach(async () => {
  await tiles?.close();
  tiles = null;
  await closeWorlds();
});
const SMALL = '/npm/x@1.0.0/x.js';

describe('a script that a stored tile names', () => {
  it('is fetched once, with what it names in turn, and with nothing of anyone', async () => {
    tiles = await TileLibraries.start();
    const page = pageWith(at(CHART), at(MODULE), at(THREE).replace('https:', ''));
    await tiles.stores('alice', page);
    expect(tiles.requests.map((request) => request.path).sort()).toEqual([CHART, MODULE, PART, THREE].sort());
    for (const { path: asked, headers } of tiles.requests) {
      expect([headers.host, headers['user-agent'], headers['accept-encoding']], asked).toEqual([new URL(at(asked)).host, 'Tilee-libraries/1', 'identity']);
      for (const name of ['cookie', 'referer', 'authorization', 'origin', 'x-forwarded-for']) expect(headers[name], name).toBeUndefined();
    }
    // Stored again, shown to others, named by somebody else, loaded: nothing is asked for again.
    await tiles.stores('alice', page, 'published');
    await tiles.stores('bob', page);
    expect([await tiles.missing('alice'), await tiles.missing('bob')]).toEqual([[], []]);
    expect(await tiles.statuses(CHART, MODULE, PART, THREE)).toEqual([200, 200, 200, 200]);
    expect(tiles.requests).toHaveLength(4);
  });

  it("is loaded from the tiles' origin: the document names it there, and leaves every other byte as it was", async () => {
    tiles = await TileLibraries.start();
    const { world } = tiles;
    const elsewhere = '<script>const no = "https://cdn.jsdelivr.net.example/npm/x@1.0.0/x.js";</script>';
    const page = pageWith(CHART, MODULE, at(THREE).replace('https:', '')).replace('<script src="https', `${elsewhere}<script integrity="sha384-x" crossorigin="anonymous" src="https`);
    await tiles.stores('alice', page);
    const { url } = (await tiles.board('alice')).widgets.todo!;
    const answer = await world.widget(url.slice(world.widgetOrigin.length));
    const sent = await answer.text();
    const here = page.replace(at(THREE).replace('https:', ''), at(THREE)).replaceAll(/https:\/\/(cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com)\//g, `${world.widgetOrigin}/`);
    expect(sent.slice(sent.indexOf(elsewhere), sent.indexOf('</head>'))).toBe(here.slice(here.indexOf(elsewhere), here.indexOf('</head>')));
    const policy = answer.headers.get('content-security-policy')!;
    expect(policy).toContain(`script-src 'unsafe-inline' ${world.widgetOrigin}/npm/ ${world.widgetOrigin}/gh/ ${world.widgetOrigin}/ajax/libs/;`);
    expect(policy).not.toMatch(/jsdelivr|cloudflare/);
  });

  it('is waited for by a frame that loads it while it is fetched', async () => {
    tiles = await TileLibraries.start();
    let letGo = () => {};
    const held = new Promise<void>((resolve) => (letGo = resolve));
    tiles.have(CHART, (_, res) => void held.then(() => res.writeHead(200).end('window.late = 1;')));
    await tiles.uploads('alice', pageWith(CHART));
    let answered = false;
    const loaded = tiles.loads(CHART).then(async (answer) => {
      answered = true;
      return [answer.status, await answer.text()];
    });
    // Another script that nobody fetches is refused meanwhile.
    expect((await tiles.loads(SMALL)).status).toBe(404);
    expect(answered).toBe(false);
    letGo();
    expect(await loaded).toEqual([200, 'window.late = 1;']);
    await tiles.world.settled();
  });

  it('is fetched for nobody who only asks for it', async () => {
    tiles = await TileLibraries.start();
    tiles.have(SMALL);
    const asking: Record<string, string>[] = [{}, { cookie: 'board_session=anything' }, { origin: 'null', 'sec-fetch-site': 'cross-site' }];
    for (const headers of asking) expect((await tiles.loads(SMALL, headers)).status).toBe(404);
    await tiles.world.settled();
    expect(tiles.requests).toEqual([]);
    // So is one that could not be had: asking for it does not have the server try again.
    tiles.haveNoMore(CHART);
    await tiles.stores('alice', pageWith(CHART));
    expect(await tiles.statuses(CHART, CHART, CHART)).toEqual([404, 404, 404]);
    await tiles.world.settled();
    expect(tiles.asked(CHART)).toBe(1);
  });
});

describe('what the tiles\' origin gives', () => {
  const FIXED = {
    'content-type': 'text/javascript; charset=utf-8',
    'cache-control': 'public, max-age=31536000, immutable',
    'access-control-allow-origin': '*',
    'access-control-allow-credentials': null,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
    'cross-origin-resource-policy': 'cross-origin',
    'referrer-policy': 'no-referrer',
    'content-disposition': null,
    'set-cookie': null,
  };
  /** A file that is a page by its bytes. */
  const DOCUMENT = '/npm/evil@1.0.0/x.js';
  const start = async () => {
    tiles = await TileLibraries.start();
    tiles.have(DOCUMENT, '<!doctype html><script>alert(document.domain)</script>');
    await tiles.stores('alice', pageWith(DOCUMENT));
    return tiles;
  };

  it('is the file byte for byte, a script whatever its bytes are, which a browser keeps for good', async () => {
    const { loads, text } = bound(await start());
    const answer = await loads(DOCUMENT, { cookie: 'x=1', origin: 'null' });
    expect([answer.status, await answer.text()]).toEqual([200, text(DOCUMENT)]);
    expect(Object.fromEntries(Object.keys(FIXED).map((name) => [name, answer.headers.get(name)]))).toEqual(FIXED);
    const etag = answer.headers.get('etag')!;
    const same = await loads(DOCUMENT, { 'if-none-match': etag });
    expect([same.status, same.headers.get('etag')]).toEqual([304, etag]);
    const head = await loads(DOCUMENT, {}, { method: 'HEAD' });
    expect([head.status, await head.text()]).toEqual([200, '']);
  });

  it('is no document, frame, worker, style or picture', async () => {
    const { loads } = bound(await start());
    for (const kind of ['document', 'iframe', 'frame', 'object', 'embed', 'worker', 'sharedworker', 'serviceworker', 'style', 'image']) {
      const answer = await loads(DOCUMENT, { 'sec-fetch-dest': kind });
      expect([answer.status, answer.headers.get('cache-control')], kind).toEqual([403, 'no-store']);
      expect(answer.headers.get('content-security-policy'), kind).toMatch(/sandbox/);
      expect(answer.headers.get('content-type'), kind).not.toMatch(/html|javascript/);
    }
    expect((await loads(DOCUMENT, { 'service-worker': 'script' })).status).toBe(403);
    const posted = await loads(DOCUMENT, {}, { method: 'POST' });
    expect([posted.status, posted.headers.get('cache-control')]).toEqual([405, 'no-store']);
  });

  it('has one address, and nothing else of the origin is under it', async () => {
    const { loads } = bound(await start());
    for (const other of [`${DOCUMENT}?x=1`, `${DOCUMENT}/`, DOCUMENT.replace('x.js', '%78.js'), DOCUMENT.replace('evil', 'EVIL'), DOCUMENT.replace('1.0.0', '1.0')]) {
      const answer = await loads(other);
      expect([answer.status, answer.headers.get('content-type'), answer.headers.get('cache-control')], other).toEqual([404, 'text/plain; charset=utf-8', 'no-store']);
    }
    for (const out of ['/npm/../w/alice/todo/', '/npm/x@1.0.0/../../f/abc', '/npm/%2e%2e/w/alice/todo/', '/ajax/libs/..%2f..%2fw/x/1.0.0/x.js']) {
      const answer = await loads(out);
      expect(answer.status, out).not.toBe(200);
      expect(answer.headers.get('content-type') ?? '', out).not.toMatch(/javascript/);
    }
  });

  it('is nothing once its bytes are gone or cut short, except to a browser that has them', async () => {
    const { loads } = bound(await start());
    const etag = (await loads(DOCUMENT)).headers.get('etag')!;
    const folder = path.join(tiles!.world.dataDir, 'tile-libraries');
    const [file] = fs.readdirSync(folder);
    for (const lose of [() => fs.truncateSync(path.join(folder, file!), 10), () => fs.rmSync(path.join(folder, file!))]) {
      lose();
      expect((await loads(DOCUMENT, { 'if-none-match': etag })).status).toBe(304);
      const gone = await loads(DOCUMENT);
      expect([gone.status, gone.headers.get('cache-control')]).toEqual([404, 'no-store']);
    }
  });

  it('is given to one address 1200 times a minute', async () => {
    const { loads } = bound(await start());
    const statuses = new Set<number>();
    for (let i = 0; i < 1200; i += 100) for (const { status } of await Promise.all(Array.from({ length: 100 }, () => loads(SMALL, {}, { from: '198.51.100.1' })))) statuses.add(status);
    expect([...statuses]).toEqual([404]);
    expect((await loads(SMALL, {}, { from: '198.51.100.1' })).status).toBe(429);
    expect((await loads(SMALL, {}, { from: '198.51.100.2' })).status).toBe(404);
  }, 60_000);
});

describe('with TILE_LIBRARIES=direct', () => {
  it('a browser loads the libraries itself: the page goes as it is, its policy names the hosts, and the server fetches, notes and gives nothing', async () => {
    tiles = await TileLibraries.start(['alice'], { env: { TILE_LIBRARIES: 'direct' } });
    const { world } = tiles;
    await tiles.stores('alice', pageWith(CHART));
    expect(await tiles.missing('alice')).toEqual([]);
    const { url } = (await tiles.board('alice')).widgets.todo!;
    const answer = await world.widget(url.slice(world.widgetOrigin.length));
    expect(answer.headers.get('content-security-policy')).toContain("script-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com;");
    expect(await answer.text()).toContain(`<script src="${at(CHART)}"></script>`);
    expect([await tiles.statuses(CHART), tiles.requests, tiles.noted()]).toEqual([[404], [], {}]);
    expect(world.db.prepare('SELECT (SELECT COUNT(*) FROM tile_library_names) + (SELECT COUNT(*) FROM tile_library_views) AS n').get()).toEqual({ n: 0 });
  });
});

describe('without accounts', () => {
  it("the pages of the folder name what is fetched, and are given with the tiles' origin", async () => {
    const hosts = await codeHosts();
    try {
      const { world, workspace } = await createLocalWorld({ reach: hosts.reach });
      fs.writeFileSync(path.join(workspace, 'widgets', 'todo', 'index.html'), pageWith(CHART));
      expect((await world.api('GET', '/api/board')).status).toBe(200);
      await world.settled();
      expect(hosts.requests.map((request) => request.path)).toEqual([CHART]);
      expect(await (await world.widget('/w/local/todo/')).text()).toContain(`<script src="${world.widgetOrigin}${CHART}"></script>`);
      expect(await (await world.widget(CHART)).text()).toBe(hosts.answers.get(CHART));
      expect(fs.existsSync(path.join(world.dataDir, 'tile-libraries.sqlite'))).toBe(true);
    } finally {
      await hosts.close();
    }
  });

  it('a file of an older version, with what is kept, is left as it is: the tiles go without their libraries', async () => {
    const dataDir = await tempDir();
    const file = path.join(dataDir, 'tile-libraries.sqlite');
    const older = new DatabaseSync(file);
    older.exec('CREATE TABLE tile_library_files (path TEXT PRIMARY KEY); PRAGMA user_version = 1;');
    older.close();
    const { world, workspace } = await createLocalWorld({ dataDir });
    fs.writeFileSync(path.join(workspace, 'widgets', 'todo', 'index.html'), pageWith(CHART));
    expect([(await world.api('GET', '/api/board')).status, (await world.widget('/w/local/todo/')).status, (await world.widget(CHART)).ok]).toEqual([200, 200, false]);
    const left = new DatabaseSync(file);
    expect([left.prepare('PRAGMA user_version').get(), left.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()]).toEqual([{ user_version: 1 }, [{ name: 'tile_library_files' }]]);
    left.close();
  });
});

/** Its functions, to be used on their own. */
const bound = (of: TileLibraries) => ({ loads: of.loads.bind(of), text: of.text.bind(of) });
