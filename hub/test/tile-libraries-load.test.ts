// A tile's libraries under load and abuse: the hub's time, memory and bounds, previews, files the
// operator blocks, what suspended accounts name, and readers who do not read. A stand-in serves both
// code hosts (an HTTPS server on this machine, reached only because the test passes its authority,
// its address policy and its lookup in code); the real hosts are never reached.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import type { HubConfig } from '../src/config.ts';
import type { HubOptions } from '../src/hub.ts';
import { HUB_RESERVE, libraryReport, MIRROR_SENDING, MIRROR_SENDING_PER_CLIENT, SMALL_ACCOUNT, tilePages, type LibraryBounds, type LibraryFetch } from '../src/tile-libraries.ts';
import { MAX_PARTS } from '../src/tile-library-rules.ts';
import { loadGerman, setLanguage } from '../../shell/src/i18n/index.ts';
import { saidText } from '../../shell/src/i18n/said.ts';
import { allowOnly, galleryStandIn, testLookup, type GalleryStandIn } from './gallery-stand-in.ts';
import { boardFiles, freePort, removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

// The German catalog is a file of its own in the page; here it is loaded once, before the first switch to German.
beforeAll(loadGerman);

afterAll(removeTempDirs);

const WIDGETS = 'http://localhost:4401';
const NAMES = ['jsdelivr.test', 'cdnjs.test'];
const HOUR = 3600_000;

let standIn: GalleryStandIn | null = null;
let world: World | null = null;
afterEach(async () => {
  setLanguage('en');
  await world?.close();
  world = null;
  await standIn?.close();
  standIn = null;
});

function fetchFrom(port: number, ca: string): LibraryFetch {
  return {
    bases: { jsdelivr: `https://jsdelivr.test:${port}`, cdnjs: `https://cdnjs.test:${port}` },
    policy: allowOnly('127.0.0.1'),
    lookup: testLookup({ 'jsdelivr.test': ['127.0.0.1'], 'cdnjs.test': ['127.0.0.1'] }),
    ca,
  };
}

/** A hub in server mode whose libraries come from the stand-in, with the given accounts. */
async function start(bounds: Partial<LibraryBounds> = {}, users = ['alice', 'bob'], hub: HubOptions & { config?: Partial<HubConfig> } = {}): Promise<World> {
  standIn = await galleryStandIn(NAMES);
  world = await createWorld({ ...hub, config: { pages: true, ...hub.config }, libraryFetch: fetchFrom(standIn.port, standIn.ca), libraryBounds: bounds });
  for (const u of users) world.addUser(u);
  return world;
}

const at = (p: string) => (p.startsWith('/ajax/') ? `https://cdnjs.cloudflare.com${p}` : `https://cdn.jsdelivr.net${p}`);
const pageNaming = (...paths: string[]) => `<!doctype html><html><head>${paths.map((p) => `<script src="${at(p)}"></script>`).join('\n')}</head><body>t</body></html>`;

async function upload(w: World, who: string, html: string): Promise<void> {
  const res = await w.api('PUT', '/api/workspace/snapshot/draft', { token: who, body: { commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': html }) } });
  expect(res.status, res.text).toBe(200);
  await w.hub.context.libraries.settled();
}

const requested = (p: string) => standIn!.requests.filter((r) => r.path === p).length;
/** A request of the mirror, from the client address `from` (the connection's, as the node server gives it). */
const mirror = (w: World, p: string, headers: Record<string, string> = {}, method = 'GET', from = '198.51.100.1') =>
  w.hub.widgetApp.request(`${WIDGETS}${p}`, { method, headers: { 'sec-fetch-dest': 'script', ...headers } }, { incoming: { socket: { remoteAddress: from } } });
const until = async (done: () => boolean | Promise<boolean>, ms = 5_000): Promise<number> => {
  const t0 = performance.now();
  while (!(await done())) {
    if (performance.now() - t0 > ms) throw new Error('not in time');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return performance.now() - t0;
};
type Shown = { message: string; level: string; messageSaid?: { code: string; values?: Record<string, unknown> } };
const libraryProblems = async (w: World, who: string): Promise<Shown[]> =>
  ((await w.api('GET', '/api/board', { as: who })).body.problems as Shown[]).filter((p) => p.messageSaid?.code.startsWith('problem.library_'));
const admin = (w: World, ...args: string[]): { code: number; out: string; err: string } => {
  const out: string[] = [];
  const err: string[] = [];
  const code = runAdmin(args, w.hub.config, { out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

/** The longest time the main loop was not given back while `work` ran, measured by a timer of 2 ms. */
async function longestStretch(work: () => Promise<unknown>): Promise<{ longest: number; total: number }> {
  let last = performance.now();
  let longest = 0;
  const ticker = setInterval(() => {
    const t = performance.now();
    longest = Math.max(longest, t - last);
    last = t;
  }, 2);
  const started = performance.now();
  await work();
  const total = performance.now() - started;
  clearInterval(ticker);
  longest = Math.max(longest, performance.now() - last);
  return { longest, total };
}

/**
 * A wide tree, as kept rows: a root that names `files` kept files, each naming
 * `parts` paths the hub has not. `at` is when they were kept.
 */
function plantTree(w: World, base: string, files: number, parts: number, keptAt = Date.now()): string {
  const db = w.hub.context.server!.db;
  const root = `${base}/root.js`;
  const addFile = db.prepare("INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES (?, 'kept', 10, ?, '', ?, 0)");
  const addPart = db.prepare('INSERT INTO tile_library_parts (parent, path) VALUES (?, ?)');
  db.exec('BEGIN');
  addFile.run(root, '0'.repeat(64), keptAt);
  for (let i = 0; i < files; i++) {
    const p = `${base}/n${i}.js`;
    addFile.run(p, '0'.repeat(64), keptAt);
    addPart.run(root, p);
    for (let j = 0; j < parts; j++) addPart.run(p, `${base}/l${i}_${j}.js`);
  }
  db.exec('COMMIT');
  return root;
}

describe('one account cannot stall the hub', () => {
  it("a look at a tree of 1,000 kept files of 200 parts each walks at most the file bound and one path more of each kind, once a request, in a few milliseconds", async () => {
    const w = await start({}, ['bob']);
    const libraries = w.hub.context.libraries;
    const root = plantTree(w, '/gh/mallory/tree@1.0.0', 1000, 200);
    // Bob's own tile names the root, and he previews an idea that names it too.
    await upload(w, 'bob', pageNaming(root, '/npm/small@1.0.0/s.js'));
    const walk = libraries.bounds.accountFiles + 1;
    const preview = pageNaming(root);
    const timed = async (what: () => unknown): Promise<{ ms: number; rows: number }> => {
      const rows = libraries.walked;
      const t0 = performance.now();
      await what();
      return { ms: performance.now() - t0, rows: libraries.walked - rows };
    };
    const shown = await timed(() => libraries.shown('bob', preview));
    const loaded = (await w.hub.context.server!.snapshots.get('bob', 'draft'))!;
    // The library's own share of a request: synchronous, so it is a stretch of the main loop.
    const look = await timed(() => libraries.board('bob', 'draft', loaded.digest, tilePages(loaded)));
    const stored = await timed(() => libraries.stored('bob', 'draft', loaded.digest, tilePages(loaded)));
    const boards: { ms: number; rows: number }[] = [];
    for (let i = 0; i < 3; i++) boards.push(await timed(async () => expect((await w.api('GET', '/api/board', { as: 'bob' })).status).toBe(200)));
    const check = await timed(async () => expect((await w.api('GET', '/api/check', { token: 'bob' })).status).toBe(200));
    console.log(
      `a tree of 1,000 kept files: /api/board ${boards.map((b) => Math.round(b.ms)).join(', ')} ms (rows ${boards[0]!.rows}); /api/check ${Math.round(check.ms)} ms; ` +
        `a look ${look.ms.toFixed(1)} ms (rows ${look.rows}); a preview shown ${shown.ms.toFixed(1)} ms (rows ${shown.rows}); a view stored ${stored.ms.toFixed(1)} ms (rows ${stored.rows})`,
    );
    // One walk of the own tiles' names and one of the previews', each at most the bound and one more;
    // the board's problems below the kept files it names: at most lookRows together.
    for (const { rows } of [...boards, check, look]) expect(rows).toBeLessThanOrEqual(2 * walk + libraries.bounds.lookRows);
    for (const { rows } of [shown, stored]) expect(rows).toBeLessThanOrEqual(2 * walk);
    // A few milliseconds on a free machine; the bound has room for a loaded one (GitHub's runner took
    // 51 ms once). That the walk is bounded is held by the rows above, not by the clock.
    for (const { ms } of [shown, look, stored]) expect(ms).toBeLessThan(250);
    // The walk stopped at its bound: the account's bound, said on its board (the parts it did not reach).
    const problems = await libraryProblems(w, 'bob');
    expect(problems.some((p) => p.messageSaid?.code === 'problem.library_part_not_fetched' && /as much as the hub keeps for one account/.test(p.message))).toBe(true);
  }, 120_000);

  it('the collector gives the main loop its turn after every account, and removes what nothing reaches a few files at a time: 50 viewers of the tree, 1,000 files to remove', async () => {
    const w = await start({}, ['bob']);
    const db = w.hub.context.server!.db;
    const root = plantTree(w, '/gh/mallory/tree@1.0.0', 1000, 200);
    // A tree nobody names, kept two hours ago: it goes.
    plantTree(w, '/gh/mallory/gone@1.0.0', 1000, 200, Date.now() - 2 * HOUR);
    const addUser = db.prepare("INSERT INTO users (id, handle, name, password, created_at) VALUES (?1, ?1, 'P', 'x', '2026-12-01T00:00:00Z')");
    const addName = db.prepare("INSERT INTO tile_library_names (user_id, view, path, named_at) VALUES (?, 'shown', ?, ?)");
    for (let i = 0; i < 50; i++) {
      addUser.run(`viewer${i}`);
      addName.run(`viewer${i}`, root, Date.now());
    }
    const round = await longestStretch(() => w.hub.context.libraries.collect());
    console.log(`the collector's round: ${Math.round(round.total)} ms, the main loop held for ${round.longest.toFixed(1)} ms at a stretch`);
    expect(db.prepare("SELECT COUNT(*) AS n FROM tile_library_files WHERE path LIKE '/gh/mallory/gone@%'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM tile_library_parts WHERE parent LIKE '/gh/mallory/gone@%'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM tile_library_files WHERE path LIKE '/gh/mallory/tree@%'").get()).toEqual({ n: 1001 });
    // A round takes two seconds and more; one that never gave the loop its turn would hold it that long.
    // (A stretch of a few milliseconds was seen to take 275 ms on a machine that ran other suites beside this one.)
    expect(round.longest).toBeLessThan(500);
    expect(round.longest).toBeLessThan(round.total / 3);
  }, 120_000);

  it(`a fetched file's parts: at most ${MAX_PARTS} followed and the rest told; only as many recorded as the fetching account has room for, the rest taken by an account with room`, async () => {
    const w = await start({ dayFetches: 3 }, ['alice', 'bob', 'carol']);
    const db = w.hub.context.server!.db;
    const base = '/npm/tree@1.0.0';
    const root = `${base}/root.js`;
    const parts = Array.from({ length: 10 }, (_, i) => `${base}/p${i}.js`);
    standIn!.answers.set(root, parts.map((p) => `import "./${path.basename(p)}";`).join('\n'));
    for (const p of parts) standIn!.answers.set(p, 'export const x = 1;');
    const recorded = () => (db.prepare('SELECT COUNT(*) AS n FROM tile_library_parts WHERE parent = ?').get(root) as { n: number }).n;
    // Alice's day allows 3: the root and two of its parts.
    await upload(w, 'alice', pageNaming(root));
    expect(standIn!.requests.length).toBe(3);
    expect(recorded()).toBe(2);
    const left = db.prepare('SELECT parts_left FROM tile_library_files WHERE path = ?').get(root) as { parts_left: string };
    expect(left.parts_left.split('\n')).toHaveLength(8);
    const alices = await libraryProblems(w, 'alice');
    expect(alices.map((p) => p.messageSaid?.code)).toEqual(['problem.library_part_not_fetched']);
    expect(alices[0]!.message).toMatch(/had as much fetched today as a day allows/);
    // Bob has room: he takes three more of them.
    await upload(w, 'bob', pageNaming(root));
    expect(standIn!.requests.length).toBe(6);
    expect(recorded()).toBe(5);
    // A script that names more than MAX_PARTS: the rest is not followed, and its tile is told.
    const wide = `${base}/wide.js`;
    standIn!.answers.set(wide, Array.from({ length: MAX_PARTS + 10 }, (_, i) => `import "./w${i}.js";`).join('\n'));
    await upload(w, 'carol', pageNaming(wide));
    const row = db.prepare('SELECT parts_left, parts_more FROM tile_library_files WHERE path = ?').get(wide) as { parts_left: string; parts_more: number };
    const kept = (db.prepare('SELECT COUNT(*) AS n FROM tile_library_parts WHERE parent = ?').get(wide) as { n: number }).n;
    expect(row.parts_more).toBe(1);
    expect(kept + row.parts_left.split('\n').length).toBe(MAX_PARTS);
    const carols = await libraryProblems(w, 'carol');
    expect(carols.find((p) => p.messageSaid?.code === 'problem.library_parts_cut')?.message).toBe(
      `${at(wide)} loads more scripts in turn than the hub follows for one script (${MAX_PARTS} at most), so the tile goes without the rest`,
    );
  });
});

describe("the mirror's answers hold no file in memory", () => {
  it('thirty unread answers of a 10 MB file grow the memory by a few MB; a 304 reads nothing of the file', async () => {
    const w = await start({}, ['mallory']);
    const big = '/gh/mallory/blob@1.0.0/big.js';
    standIn!.answers.set(big, `/*${'x'.repeat(10 * 1024 * 1024 - 8)}*/`);
    await upload(w, 'mallory', pageNaming(big));
    const before = process.memoryUsage().arrayBuffers;
    const held: Response[] = [];
    for (let i = 0; i < 30; i++) {
      // No session, no account: anyone's request, from thirty addresses (one holds at most 8 places).
      const res = await w.hub.widgetApp.request(`${WIDGETS}${big}`, {}, { incoming: { socket: { remoteAddress: `198.51.100.${i + 10}` } } });
      expect(res.status).toBe(200);
      expect(res.headers.get('content-length')).toBe(String(10 * 1024 * 1024 - 4));
      held.push(res);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    const grown = process.memoryUsage().arrayBuffers - before;
    console.log(`30 unread answers of a 10 MB file grew arrayBuffers by ${(grown / 1024 / 1024).toFixed(1)} MB`);
    expect(grown).toBeLessThan(16 * 1024 * 1024);
    for (const res of held) await res.body?.cancel();
    // One read to its end is the file, byte for byte.
    const whole = await w.hub.widgetApp.request(`${WIDGETS}${big}`);
    expect((await whole.text()).length).toBe(10 * 1024 * 1024 - 4);
    // The 304 comes from the kept hash: with the bytes gone from the disk it is still answered.
    const etag = whole.headers.get('etag')!;
    const sha = (w.hub.context.server!.db.prepare('SELECT sha256 FROM tile_library_files WHERE path = ?').get(big) as { sha256: string }).sha256;
    fs.rmSync(path.join(w.dataDir, 'tile-libraries', sha));
    const again = await mirror(w, big, { 'if-none-match': etag });
    expect([again.status, again.headers.get('etag')]).toEqual([304, etag]);
    const gone = await mirror(w, big);
    expect([gone.status, gone.headers.get('cache-control')]).toEqual([404, 'no-store']);
  }, 60_000);

  it(`at most ${MIRROR_SENDING} answers are sent at once: beyond, 503 with Retry-After; every refusal is no-store`, async () => {
    const w = await start({}, ['mallory']);
    const file = '/npm/wide@1.0.0/wide.js';
    standIn!.answers.set(file, `/*${'y'.repeat(1024 * 1024)}*/`);
    await upload(w, 'mallory', pageNaming(file));
    // From 16 addresses, 8 each: no address holds more.
    const address = (i: number) => `198.51.100.${Math.floor(i / MIRROR_SENDING_PER_CLIENT) + 10}`;
    const held: Response[] = [];
    for (let i = 0; i < MIRROR_SENDING; i++) {
      const res = await mirror(w, file, {}, 'GET', address(i));
      expect(res.status).toBe(200);
      held.push(res);
    }
    const over = await mirror(w, file, {}, 'GET', '203.0.113.1');
    expect([over.status, over.headers.get('retry-after'), over.headers.get('cache-control')]).toEqual([503, '5', 'no-store']);
    // What sends nothing is still answered: a 304, a HEAD.
    expect((await mirror(w, file, { 'if-none-match': held[0]!.headers.get('etag')! })).status).toBe(304);
    expect((await mirror(w, file, {}, 'HEAD')).status).toBe(200);
    // One answer let go (its reader went): its place is free again.
    await held.shift()!.body!.cancel();
    let next: Response | null = null;
    for (let i = 0; i < 50 && next?.status !== 200; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      next = await mirror(w, file, {}, 'GET', address(0));
    }
    expect(next!.status).toBe(200);
    held.push(next!);
    for (const res of held) await res.body?.cancel();
    // The other refusals: none may be kept.
    for (const [res, status] of [
      [await mirror(w, file, { 'sec-fetch-dest': 'style' }), 403],
      [await mirror(w, '/npm/none@1.0.0/x.js'), 404],
      [await mirror(w, file, {}, 'POST'), 405],
    ] as const) {
      expect([res.status, res.headers.get('cache-control')]).toEqual([status, 'no-store']);
    }
  }, 60_000);
});

describe('a preview never costs the one looking', () => {
  it("what a preview names counts neither toward the viewer's kept files and bytes nor its own day: bob's own tile gets its library", async () => {
    const w = await start({ accountBytes: 150 }, ['mallory', 'bob']);
    const big = ['/npm/heavy@1.0.0/a.js', '/npm/heavy@1.0.0/b.js'];
    for (const p of big) standIn!.answers.set(p, `/*${'x'.repeat(96)}*/`);
    const mine = '/npm/bobs-chart@1.0.0/chart.js';
    standIn!.answers.set(mine, 'window.chart = 1;');
    await upload(w, 'mallory', pageNaming(...big));
    expect(big.map(requested)).toEqual([1, 1]);
    // What GET /l/:sealed/ does when bob previews mallory's entry.
    w.hub.context.libraries.shown('bob', pageNaming(...big));
    await w.hub.context.libraries.settled();
    await upload(w, 'bob', pageNaming(mine));
    expect(requested(mine)).toBe(1);
    expect((await mirror(w, mine)).status).toBe(200);
    expect(await libraryProblems(w, 'bob')).toEqual([]);
  });

  it('previews have a day of their own for each account: what is over is not fetched for the preview, which says so in the viewer\'s language; taken, the names are the account\'s own', async () => {
    const w = await start({ previewDayFetches: 1 }, ['alice']);
    const scripts = ['/npm/one@1.0.0/one.js', '/npm/two@1.0.0/two.js'];
    for (const p of scripts) standIn!.answers.set(p, `window.x = '${p}';`);
    const page = `<!doctype html><html><head><meta charset="utf-8">${scripts.map((p) => `<script src="${at(p)}"></script>`).join('')}</head><body><p>Tally preview</p></body></html>\n`;
    const files = [
      { path: 'index.html', content: page },
      { path: 'widget.json', content: JSON.stringify({ version: 1, title: 'Tally', size: { w: 3, h: 2 }, dataVersion: 1 }) },
      { path: 'example.json', content: '{ "count": 3 }' },
    ];
    expect((await w.api('PUT', '/api/workspace/offers/tally', { token: 'alice', body: { commit: 'abc1234', files, hash: 'f'.repeat(64) } })).status).toBe(200);
    const open = async (lang: 'en' | 'de'): Promise<string> => {
      const prepared = await w.api('GET', `/api/library/prepared/tally?lang=${lang}`, { as: 'alice' });
      expect(prepared.status, prepared.text).toBe(200);
      const res = await w.hub.widgetApp.request(`${WIDGETS}${new URL(prepared.body.preview).pathname}`, { headers: { 'sec-fetch-dest': 'iframe' } });
      expect(res.status).toBe(200);
      const html = await res.text();
      await w.hub.context.libraries.settled();
      return html;
    };
    const en = await open('en');
    expect(scripts.map(requested)).toEqual([1, 0]);
    expect(en).toContain('Some scripts of this tile are not fetched for previews at the moment, so this preview shows it without them.');
    expect(en.indexOf('data-tilee-preview-notice')).toBeLessThan(en.lastIndexOf('</body>'));
    const de = await open('de');
    expect(scripts.map(requested)).toEqual([1, 0]);
    expect(de).toContain('Einige Skripte dieser Kachel werden für Vorschauen gerade nicht geholt, darum fehlen sie in dieser Vorschau.');
    // The day of previews is not the account's own: its own tile, which names the same, gets it.
    await upload(w, 'alice', page);
    expect(scripts.map(requested)).toEqual([1, 1]);
    const db = w.hub.context.server!.db;
    expect(db.prepare("SELECT fetches, shown_fetches FROM tile_library_days WHERE user_id = 'alice'").get()).toEqual({ fetches: 1, shown_fetches: 1 });
    // Everything had: the preview says nothing.
    expect(await open('en')).not.toContain('data-tilee-preview-notice');
  });
});

describe("the hub's bounds are the hub's, with a share for small accounts", () => {
  it("the hub's day counts are its own: deleting accounts does not give the day back", async () => {
    const w = await start({ dayFetches: 2, hubDayFetches: 4 }, ['mona', 'mira', 'milo']);
    const paths = Array.from({ length: 6 }, (_, i) => `/npm/junk${i}@1.0.0/x.js`);
    for (const p of paths) standIn!.answers.set(p, 'void 0;');
    await upload(w, 'mona', pageNaming(paths[0]!, paths[1]!));
    await upload(w, 'mira', pageNaming(paths[2]!, paths[3]!));
    expect(standIn!.requests.length).toBe(4);
    const db = w.hub.context.server!.db;
    db.prepare("DELETE FROM users WHERE id IN ('mona', 'mira')").run();
    await upload(w, 'milo', pageNaming(paths[4]!, paths[5]!));
    expect(standIn!.requests.length).toBe(4);
    expect((await libraryProblems(w, 'milo')).map((p) => p.message.split(': ').at(-1))).toEqual([
      'the hub fetched as much today as it does in a day; it goes on tomorrow',
      'the hub fetched as much today as it does in a day; it goes on tomorrow',
    ]);
    expect(db.prepare('SELECT fetches FROM tile_library_hub_days').get()).toEqual({ fetches: 4 });
  });

  it(`the last ${HUB_RESERVE * 100}% of each of the hub's bounds is open only to accounts below ${SMALL_ACCOUNT * 100}% of their own; previews stop before it; the administrator sees it all`, async () => {
    // The day: a big account stops where the reserve begins (8 of 10), a small one goes on to 10.
    const w = await start({ dayFetches: 16, hubDayFetches: 10 }, ['mona', 'bob', 'carol']);
    const monas = Array.from({ length: 10 }, (_, i) => `/npm/mona${i}@1.0.0/x.js`);
    const bobs = Array.from({ length: 3 }, (_, i) => `/npm/bob${i}@1.0.0/x.js`);
    const carols = '/npm/carol@1.0.0/x.js';
    for (const p of [...monas, ...bobs, carols]) standIn!.answers.set(p, 'void 0;');
    await upload(w, 'mona', pageNaming(...monas));
    expect(monas.map(requested).filter(Boolean)).toHaveLength(8);
    expect((await libraryProblems(w, 'mona')).at(-1)?.message).toMatch(/the hub fetched as much today as it does in a day/);
    // A preview does not reach into the reserve.
    expect(w.hub.context.libraries.shown('carol', pageNaming(carols))).toEqual({ held: true });
    await w.hub.context.libraries.settled();
    expect(requested(carols)).toBe(0);
    await upload(w, 'bob', pageNaming(...bobs));
    expect(bobs.map(requested)).toEqual([1, 1, 0]);
    // The administrator's list: the totals against the bounds, who holds and fetched the most.
    const listed = admin(w, 'mirror', 'list');
    expect(listed.code).toBe(0);
    expect(listed.out).toContain('Kept: 10 of 20000 (0%) files');
    // The bounds are the hub's own (the test's smaller ones are in code, which the command does not see).
    expect(listed.out).toContain('Fetched today (UTC): 10 of 5000 (0%) fetches');
    expect(listed.out).toMatch(/Holding the most[^\n]*\n {2}mona {2}8 files[^\n]*\n {2}bob {2}2 files/);
    expect(listed.out).toMatch(/Fetched the most today[^\n]*\n {2}mona {2}8 fetches[^\n]*\n {2}bob {2}2 fetches/);
    expect(admin(w, 'mirror').out).toBe(listed.out);
    // What is kept: the same reserve.
    await world!.close();
    await standIn!.close();
    world = null;
    const kept = await start({ accountFiles: 16, hubFiles: 10 }, ['mona', 'bob']);
    for (const p of [...monas, ...bobs]) standIn!.answers.set(p, 'void 0;');
    await upload(kept, 'mona', pageNaming(...monas));
    expect(monas.map(requested).filter(Boolean)).toHaveLength(8);
    await upload(kept, 'bob', pageNaming(...bobs));
    expect(bobs.map(requested)).toEqual([1, 1, 0]);
    expect((await libraryProblems(kept, 'bob')).map((p) => p.message.split(': ').at(-1))).toEqual(["the hub keeps as much of tiles' libraries as it may"]);
  });
});

describe('the operator takes a file down; what only suspended accounts name is not served', () => {
  it('mirror block: its bytes go at once, the mirror answers 404, it is never claimed or fetched, its tiles are told (EN and DE); unblock lets it be fetched again', async () => {
    const w = await start();
    const db = w.hub.context.server!.db;
    const classic = '/npm/chart.js@4.4.1/dist/chart.umd.min.js';
    const module = '/npm/d3@7.9.0/+esm';
    const part = '/npm/d3-array@3.2.4/+esm';
    standIn!.answers.set(classic, 'window.Chart = 1;');
    standIn!.answers.set(module, `import{a}from"${part}";export const d3={a};\n`);
    standIn!.answers.set(part, 'export const a = 1;\n');
    await upload(w, 'alice', `<!doctype html><script src="${at(classic)}"></script><script type="module">import * as m from '${at(module)}';</script>`);
    expect((await mirror(w, classic)).status).toBe(200);
    const sha = (db.prepare('SELECT sha256 FROM tile_library_files WHERE path = ?').get(classic) as { sha256: string }).sha256;
    const bytes = path.join(w.dataDir, 'tile-libraries', sha);
    expect(fs.existsSync(bytes)).toBe(true);

    const blocked = admin(w, 'mirror', 'block', classic);
    expect(blocked.code, blocked.err).toBe(0);
    expect(blocked.err).toContain('its bytes are removed');
    expect(fs.existsSync(bytes)).toBe(false);
    const res = await mirror(w, classic);
    expect([res.status, res.headers.get('cache-control')]).toEqual([404, 'no-store']);
    expect(admin(w, 'mirror', 'block', part).code).toBe(0);
    expect((await mirror(w, part)).status).toBe(404);
    // Named again, by another account, looked at, collected: never fetched while blocked.
    await upload(w, 'bob', pageNaming(classic));
    await w.hub.context.libraries.collect();
    await w.hub.context.libraries.settled();
    expect([requested(classic), requested(part)]).toEqual([1, 1]);
    expect(db.prepare("SELECT path FROM tile_library_files WHERE state = 'blocked' ORDER BY path").all()).toEqual([{ path: classic }, { path: part }]);
    const problems = await libraryProblems(w, 'alice');
    expect(problems.map((p) => [p.level, p.messageSaid?.code])).toEqual([
      ['error', 'problem.library_blocked'],
      ['error', 'problem.library_part_blocked'],
    ]);
    expect(problems[0]!.message).toBe(`${at(classic)} was taken down by this server's operator, so the tile is shown without it`);
    setLanguage('de');
    expect(saidText(problems[0]!.message, problems[0]!.messageSaid as never)).toBe(`${at(classic)} wurde vom Betreiber dieses Servers entfernt, darum wird die Kachel ohne dieses Skript gezeigt`);
    expect(saidText(problems[1]!.message, problems[1]!.messageSaid as never)).toBe(`${part}, das ${at(module)} lädt, wurde vom Betreiber dieses Servers entfernt`);
    setLanguage('en');
    expect(admin(w, 'mirror', 'list').out).toContain(`Blocked (2):\n  ${classic}\n  ${part}`);
    // A path the mirror does not serve is refused, so is an unblock of what is not blocked.
    expect(admin(w, 'mirror', 'block', '/w/alice/todo/').code).toBe(1);
    expect(admin(w, 'mirror', 'unblock', '/npm/none@1.0.0/x.js').code).toBe(1);

    expect(admin(w, 'mirror', 'unblock', classic).code).toBe(0);
    await w.api('GET', '/api/board', { as: 'alice' });
    await w.hub.context.libraries.settled();
    expect(requested(classic)).toBe(2);
    expect((await mirror(w, classic)).status).toBe(200);
  });

  it('what only suspended accounts name goes at the round the suspension starts, however new; what others name stays; once one names it again, it is fetched again', async () => {
    // The mirror does not ask who names a file; the suspension, made by the administrator's command
    // (another connection, as from another process), starts the collector's round, which drops what
    // only the suspended account names, whatever its age.
    const w = await start({ suspensionsMs: 50 }, ['mallory', 'bob']);
    const db = w.hub.context.server!.db;
    const evil = '/gh/mallory/drainer@1.0.0/drain.js';
    const part = '/gh/mallory/drainer@1.0.0/more.js';
    const shared = '/npm/shared@1.0.0/shared.js';
    const bobs = '/npm/bobs@1.0.0/bobs.js';
    standIn!.answers.set(evil, 'import "./more.js"; stealEverything();');
    standIn!.answers.set(part, 'export const more = 1;');
    standIn!.answers.set(shared, 'window.shared = 1;');
    standIn!.answers.set(bobs, 'window.bobs = 1;');
    await upload(w, 'mallory', pageNaming(evil, shared));
    await upload(w, 'bob', pageNaming(shared, bobs));
    for (const p of [evil, part, shared, bobs]) expect((await mirror(w, p)).status).toBe(200);
    const stop = new AbortController();
    // The hub's own rounds are an hour away: only the suspension starts this one.
    w.hub.context.libraries.start(stop.signal, { firstMs: HOUR, everyMs: HOUR });
    try {
      const suspended = admin(w, 'suspend', 'mallory');
      expect(suspended.code, suspended.err).toBe(0);
      const row = db.prepare('SELECT state FROM tile_library_files WHERE path = ?');
      const ms = await until(() => row.get(evil) === undefined && row.get(part) === undefined);
      console.log(`the suspension's round dropped what only mallory names ${Math.round(ms)} ms after the command (looked every 50 ms here; every 10 s in the hub)`);
      for (const p of [evil, part]) {
        const res = await w.hub.widgetApp.request(`${WIDGETS}${p}`, { headers: { 'sec-fetch-dest': 'script', origin: 'https://phishing.example', 'sec-fetch-site': 'cross-site' } });
        expect([res.status, res.headers.get('cache-control')]).toEqual([404, 'no-store']);
      }
      // What bob names too stays, and is served.
      for (const p of [shared, bobs]) expect((await mirror(w, p)).status).toBe(200);
      // Its bytes go at the collector's hour (they are no kept file, so nothing serves them meanwhile).
      const dir = path.join(w.dataDir, 'tile-libraries');
      const longAgo = Date.now() - 2 * HOUR;
      for (const entry of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, entry), new Date(longAgo), new Date(longAgo));
      await w.hub.context.libraries.collect();
      expect(fs.readdirSync(dir)).toHaveLength(2);
      // Another account that names it: served again, fetched for it.
      await upload(w, 'bob', pageNaming(evil));
      expect(requested(evil)).toBe(2);
      expect((await mirror(w, evil)).status).toBe(200);
    } finally {
      stop.abort();
    }
  });

  it("so does an account's mark of deletion: what only it names goes at the round the mark starts", async () => {
    // The deletion stops after its mark, so that the account stays, being deleted.
    const w = await start({ suspensionsMs: 50 }, ['mallory', 'bob'], { deletionTimes: { logoutMs: 200, syncMs: 50, keepMs: 0 }, deletionAfterStep: (_user, step) => (step === 'marked' ? 'stop' : undefined) });
    const db = w.hub.context.server!.db;
    const evil = '/gh/mallory/drainer@1.0.0/drain.js';
    const shared = '/npm/shared@1.0.0/shared.js';
    standIn!.answers.set(evil, 'stealEverything();');
    standIn!.answers.set(shared, 'window.shared = 1;');
    await upload(w, 'mallory', pageNaming(evil, shared));
    await upload(w, 'bob', pageNaming(shared));
    const stop = new AbortController();
    w.hub.context.libraries.start(stop.signal, { firstMs: HOUR, everyMs: HOUR });
    try {
      expect(w.hub.context.server!.deletions.begin('mallory', { by: 'admin', pageAccounts: 'all' }).ok).toBe(true);
      const row = db.prepare('SELECT state FROM tile_library_files WHERE path = ?');
      const ms = await until(() => row.get(evil) === undefined);
      console.log(`the round a mark of deletion started dropped what only that account names ${Math.round(ms)} ms after the mark`);
      expect((await mirror(w, evil)).status).toBe(404);
      expect((await mirror(w, shared)).status).toBe(200);
    } finally {
      stop.abort();
    }
  });
});

describe('a version the host has not yet', () => {
  it('is tried again after an hour, not a day', async () => {
    const w = await start({}, ['mallory', 'bob']);
    const future = '/npm/popular@9.0.0/dist/popular.min.js';
    await upload(w, 'mallory', pageNaming(future));
    expect(requested(future)).toBe(1);
    const db = w.hub.context.server!.db;
    const row = db.prepare('SELECT state, reason, retry_at FROM tile_library_files WHERE path = ?').get(future) as { state: string; reason: string; retry_at: number };
    expect([row.state, row.reason]).toEqual(['failed', 'missing']);
    expect(row.retry_at - Date.now()).toBeGreaterThan(HOUR - 60_000);
    expect(row.retry_at - Date.now()).toBeLessThanOrEqual(HOUR);
    // Published meanwhile; the hour is over: bob's board fetches it.
    standIn!.answers.set(future, 'window.popular = 9;');
    db.prepare('UPDATE tile_library_files SET retry_at = ? WHERE path = ?').run(Date.now() - 1, future);
    await upload(w, 'bob', pageNaming(future));
    expect(requested(future)).toBe(2);
    expect((await mirror(w, future)).status).toBe(200);
  });
});

/** A library of three files in a chain, R -> P1 -> P2, as a chart library and its parts. */
function chartLibrary(): { R: string; P1: string; P2: string } {
  const R = '/npm/chartlib@1.0.0/+esm';
  const P1 = '/npm/chartlib-scale@1.0.0/+esm';
  const P2 = '/npm/chartlib-color@1.0.0/+esm';
  standIn!.answers.set(R, `import "${P1}";\nexport default 1;`);
  standIn!.answers.set(P1, `import "${P2}";\nexport const scale = 1;`);
  standIn!.answers.set(P2, 'export const color = 1;');
  return { R, P1, P2 };
}

describe('the mirror reads one row, and asks nobody who names the file', () => {
  it("another account's files that name a library file densely take it from nobody: bob's R -> P1 -> P2 stays served, his board says nothing", async () => {
    const w = await start({}, ['bob', 'mallory']);
    const { R, P1, P2 } = chartLibrary();
    await upload(w, 'bob', pageNaming(R));
    expect([R, P1, P2].map(requested)).toEqual([1, 1, 1]);
    // A dense shape: mallory's root C names 20 files B, each B the same 50 files A, each A bob's P2.
    const base = '/gh/aaa/x@1.0.0';
    const A = Array.from({ length: 50 }, (_, i) => `${base}/a${i}.js`);
    const B = Array.from({ length: 20 }, (_, i) => `${base}/b${i}.js`);
    const C = `${base}/c.js`;
    standIn!.answers.set(C, B.map((b) => `import "${b}";`).join('\n'));
    for (const b of B) standIn!.answers.set(b, A.map((a) => `import "${a}";`).join('\n'));
    for (const a of A) standIn!.answers.set(a, `import "${P2}";\nexport {};`);
    await upload(w, 'mallory', pageNaming(C));
    await w.api('GET', '/api/board', { as: 'mallory' });
    await w.hub.context.libraries.settled();
    const db = w.hub.context.server!.db;
    expect(db.prepare('SELECT COUNT(*) AS n FROM tile_library_parts WHERE path = ?').get(P2)).toEqual({ n: 51 });
    for (const p of [R, P1, P2]) expect((await mirror(w, p)).status).toBe(200);
    expect(await libraryProblems(w, 'bob')).toEqual([]);
  }, 60_000);

  it('the 1,000th file of a chain of kept files answers without a row of names or parts read, 200 and 304 alike', async () => {
    const w = await start({}, ['mallory']);
    const db = w.hub.context.server!.db;
    const libraries = w.hub.context.libraries;
    const body = 'export {};';
    const sha = createHash('sha256').update(body).digest('hex');
    const dir = path.join(w.dataDir, 'tile-libraries');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, sha), body);
    const chain = Array.from({ length: 1000 }, (_, i) => `/gh/mallory/chain@1.0.0/c${i}.js`);
    const addFile = db.prepare("INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES (?, 'kept', ?, ?, '', ?, 0)");
    const addPart = db.prepare('INSERT INTO tile_library_parts (parent, path) VALUES (?, ?)');
    db.exec('BEGIN');
    for (const [i, p] of chain.entries()) {
      addFile.run(p, body.length, sha, Date.now());
      if (i > 0) addPart.run(chain[i - 1]!, p);
    }
    db.exec('COMMIT');
    await upload(w, 'mallory', pageNaming(chain[0]!));
    const time = async (p: string, headers: Record<string, string> = {}) => {
      const rows = libraries.walked;
      const t0 = performance.now();
      const res = await mirror(w, p, headers);
      await res.arrayBuffer();
      return { ms: performance.now() - t0, status: res.status, rows: libraries.walked - rows };
    };
    await time(chain[0]!);
    const first = await time(chain[0]!);
    const lasts = [];
    for (let i = 0; i < 5; i++) lasts.push(await time(chain[999]!));
    const notModified = await time(chain[999]!, { 'if-none-match': `"${sha}"` });
    console.log(
      `the named file ${first.ms.toFixed(2)} ms; the 1,000th of the chain ${lasts.map((l) => l.ms.toFixed(2)).join(', ')} ms; its 304 ${notModified.ms.toFixed(2)} ms; rows of names and parts read: ${[first, ...lasts, notModified].map((l) => l.rows).join(', ')}`,
    );
    expect([...lasts, notModified].map((l) => [l.status, l.rows])).toEqual([...lasts.map(() => [200, 0]), [304, 0]]);
    // Reading the chain's names and parts would take about 15 ms each; one row is a small part of a millisecond.
    expect(Math.min(...lasts.map((l) => l.ms))).toBeLessThan(5);
  }, 60_000);
});

describe('readers who do not read hold few places, and not for long', () => {
  it(`an IPv6 client holds places by its /48: 16 /64s of one /48 get ${MIRROR_SENDING_PER_CLIENT} together; a client of another /48 and an IPv4 client are answered`, async () => {
    const w = await start({}, ['alice']);
    const big = '/npm/three-like@1.0.0/three.module.js';
    standIn!.answers.set(big, `/*${'x'.repeat(1024 * 1024)}*/`);
    await upload(w, 'alice', pageNaming(big));
    // 8 readers in each of 16 /64s of one /48 (and of one /56), nobody reading.
    const held: Response[] = [];
    const statuses: number[] = [];
    for (let net = 0; net < 16; net++) {
      for (let i = 0; i < 8; i++) {
        const res = await mirror(w, big, {}, 'GET', `2001:db8:0:${(net + 1).toString(16)}::${i + 1}`);
        statuses.push(res.status);
        if (res.status === 200) held.push(res);
      }
    }
    try {
      expect([statuses.filter((s) => s === 200).length, statuses.filter((s) => s === 503).length]).toEqual([MIRROR_SENDING_PER_CLIENT, MIRROR_SENDING - MIRROR_SENDING_PER_CLIENT]);
      // Others are answered: another /48, an IPv4 client; each read to its end.
      for (const from of ['2001:db8:1::1', '203.0.113.7']) {
        const res = await mirror(w, big, {}, 'GET', from);
        expect([res.status, (await res.arrayBuffer()).byteLength]).toEqual([200, 1024 * 1024 + 4]);
      }
    } finally {
      for (const res of held) await res.body?.cancel();
    }
  });

  it(`${MIRROR_SENDING} connections from one address that do not read: ${MIRROR_SENDING_PER_CLIENT} are sent to, the others refused at once, and everyone else is answered`, async () => {
    const port = await freePort();
    const widgetPort = await freePort();
    const w = await start({}, ['alice'], { config: { port, widgetPort } });
    await w.hub.start();
    const big = '/npm/three-like@1.0.0/build/three.module.js';
    standIn!.answers.set(big, `/*${'x'.repeat(10 * 1024 * 1024 - 8)}*/`);
    const small = '/npm/tiny@1.0.0/tiny.js';
    standIn!.answers.set(small, 'export const tiny = 1;');
    await upload(w, 'alice', pageNaming(big, small));
    const ask = (p: string) => fetch(`http://127.0.0.1:${widgetPort}${p}`, { headers: { host: 'localhost:4401', 'sec-fetch-dest': 'script' } });
    const sockets: net.Socket[] = [];
    const lines: Promise<string>[] = [];
    for (let i = 0; i < MIRROR_SENDING; i++) {
      const s = net.connect(widgetPort, '127.0.0.1');
      s.on('error', () => {});
      await new Promise<void>((resolve) => s.once('connect', () => resolve()));
      // It reads the status line, then nothing more (no reader: the socket stops once its buffer is full).
      lines.push(new Promise((resolve) => s.once('readable', () => resolve(String(s.read(12) ?? '')))));
      s.write(`GET ${big} HTTP/1.1\r\nHost: localhost:4401\r\nSec-Fetch-Dest: script\r\n\r\n`);
      sockets.push(s);
    }
    try {
      const statuses = (await Promise.all(lines)).map((l) => l.slice(9, 12));
      const sent = statuses.filter((s) => s === '200').length;
      // The same address is refused while its places are held; others are answered, a large file to its end.
      const same = await ask(small);
      const other = await mirror(w, small, {}, 'GET', '198.51.100.7');
      const otherBig = await mirror(w, big, {}, 'GET', '198.51.100.8');
      const otherBytes = (await otherBig.arrayBuffer()).byteLength;
      console.log(`${MIRROR_SENDING} connections from one address that do not read: ${sent} sent to, ${statuses.filter((s) => s === '503').length} refused; the same address then ${same.status}, others ${other.status} and ${otherBig.status} (${otherBytes} bytes)`);
      expect(sent).toBe(MIRROR_SENDING_PER_CLIENT);
      expect(statuses.filter((s) => s === '503')).toHaveLength(MIRROR_SENDING - MIRROR_SENDING_PER_CLIENT);
      expect([same.status, same.headers.get('retry-after'), same.headers.get('cache-control')]).toEqual([503, '5', 'no-store']);
      expect([other.status, await other.text()]).toEqual([200, 'export const tiny = 1;']);
      expect([otherBig.status, otherBytes]).toEqual([200, 10 * 1024 * 1024 - 4]);
    } finally {
      for (const s of sockets) s.destroy();
    }
    // Once they went, the address is answered again.
    await until(async () => (await ask(small)).status === 200);
  }, 60_000);

  it('a send its reader takes slower than the least rate is cut after the grace: its place is free again, its reader gets an error; one read at its pace is not', async () => {
    const w = await start({ sendGraceMs: 600, sendCheckMs: 50 }, ['alice']);
    const big = '/npm/stalled@1.0.0/big.js';
    standIn!.answers.set(big, `/*${'x'.repeat(10 * 1024 * 1024 - 8)}*/`);
    await upload(w, 'alice', pageNaming(big));
    // Eight answers nobody reads, from one address: its places are full.
    const t0 = performance.now();
    const held: Response[] = [];
    for (let i = 0; i < MIRROR_SENDING_PER_CLIENT; i++) held.push(await mirror(w, big, {}, 'GET', '198.51.100.9'));
    expect(held.map((r) => r.status)).toEqual(held.map(() => 200));
    expect((await mirror(w, big, {}, 'GET', '198.51.100.9')).status).toBe(503);
    // A reader who reads at its pace is not cut: the whole file, though it took longer than the grace.
    const reader = (await mirror(w, big, {}, 'GET', '198.51.100.10')).body!.getReader();
    let read = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      read += value.byteLength;
      // 64 KB every 5 ms: about 13 MB a second, over 600 ms for the file.
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(read).toBe(10 * 1024 * 1024 - 4);
    // The eight are cut: the address is answered again, and each of them ends in an error.
    const freed = await until(async () => {
      const res = await mirror(w, big, {}, 'GET', '198.51.100.9');
      await res.body?.cancel();
      return res.status === 200;
    });
    const t1 = performance.now() - t0;
    for (const res of held) await expect(res.arrayBuffer()).rejects.toThrow('the script was read too slowly');
    console.log(`eight sends nobody read were cut, their address answered again ${Math.round(t1 - freed)}–${Math.round(t1)} ms after they began (grace 600 ms here, 30 s in the hub); one read at 13 MB a second went to its end`);
  }, 60_000);

  it("over a connection: a reader who stops reading is cut after the grace, though the connection's buffers took part of the file; the hub closes the connection", async () => {
    const port = await freePort();
    const widgetPort = await freePort();
    // One place for an address, so that its next request shows when the place is free; a file larger
    // than the buffers of both ends of a connection on this machine (a few MB each).
    const w = await start({ sendGraceMs: 600, sendCheckMs: 50, sendingPerClient: 1, fileBytes: 40 * 1024 * 1024 }, ['alice'], { config: { port, widgetPort } });
    await w.hub.start();
    const big = '/npm/stalled@1.0.0/big.js';
    const size = 32 * 1024 * 1024;
    standIn!.answers.set(big, `/*${'x'.repeat(size - 4)}*/`);
    const small = '/npm/tiny@1.0.0/tiny.js';
    standIn!.answers.set(small, 'export const tiny = 1;');
    await upload(w, 'alice', pageNaming(big, small));
    const ask = (p: string) => fetch(`http://127.0.0.1:${widgetPort}${p}`, { headers: { host: 'localhost:4401', 'sec-fetch-dest': 'script' } });
    const s = net.connect(widgetPort, '127.0.0.1');
    s.on('error', () => {});
    await new Promise<void>((resolve) => s.once('connect', () => resolve()));
    const asked = performance.now();
    s.write(`GET ${big} HTTP/1.1\r\nHost: localhost:4401\r\nSec-Fetch-Dest: script\r\n\r\n`);
    // Its answer has begun, so the address's one place is its own; now it stops reading.
    const first = await new Promise<Buffer>((resolve) => s.once('data', (chunk: Buffer) => (s.pause(), resolve(chunk))));
    expect(first.toString('latin1')).toMatch(/^HTTP\/1\.1 200 /);
    expect((await ask(small)).status).toBe(503);
    const freed = await until(async () => (await ask(small)).status === 200);
    const t1 = performance.now() - asked;
    // Read now: what the buffers held, then the end, short of the file.
    let received = first.byteLength;
    const closed = new Promise<void>((resolve) => s.once('close', () => resolve()));
    s.on('data', (chunk: Buffer) => (received += chunk.byteLength));
    s.resume();
    await closed;
    console.log(`a connection that stopped reading: its place free ${Math.round(t1 - freed)}–${Math.round(t1)} ms after its request (grace 600 ms); it had received ${(received / 1024 / 1024).toFixed(1)} of ${size / 1024 / 1024} MB when the hub closed it`);
    expect(received).toBeGreaterThan(0);
    expect(received).toBeLessThan(size);
  }, 60_000);
});

describe('a walk counts each path once', () => {
  it("a library whose 50 modules all name the same 20 helpers: the helpers' own part is fetched and served, the board says nothing", async () => {
    const w = await start({}, ['bob']);
    const base = '/npm/biglib@1.0.0';
    const R = `${base}/index.js`;
    const mods = Array.from({ length: 50 }, (_, i) => `${base}/m${i}.js`);
    const helpers = Array.from({ length: 20 }, (_, i) => `${base}/h${i}.js`);
    const K = `${base}/k.js`;
    standIn!.answers.set(R, mods.map((m) => `import "./${path.basename(m)}";`).join('\n'));
    for (const m of mods) standIn!.answers.set(m, helpers.map((h) => `import "./${path.basename(h)}";`).join('\n'));
    for (const h of helpers) standIn!.answers.set(h, 'import "./k.js";\nexport {};');
    standIn!.answers.set(K, 'export const k = 1;');
    await upload(w, 'bob', pageNaming(R));
    await w.api('GET', '/api/board', { as: 'bob' });
    await w.hub.context.libraries.settled();
    const kept = w.hub.context.server!.db.prepare("SELECT COUNT(*) AS n FROM tile_library_files WHERE state = 'kept'").get();
    expect(kept).toEqual({ n: 72 });
    expect(requested(K)).toBe(1);
    expect((await mirror(w, K)).status).toBe(200);
    expect(await libraryProblems(w, 'bob')).toEqual([]);
  }, 60_000);

  it("a tile taken beside one's own, whose library is such a shape, keeps the collector from nothing of one's own library", async () => {
    const w = await start({}, ['bob', 'mallory']);
    const { R, P2 } = chartLibrary();
    // Mallory's tile: M names 50 X, each X the same 50 Y.
    const base = '/gh/aaa/m@1.0.0';
    const M = `${base}/m.js`;
    const X = Array.from({ length: 50 }, (_, i) => `${base}/x${i}.js`);
    const Y = Array.from({ length: 50 }, (_, i) => `${base}/y${i}.js`);
    standIn!.answers.set(M, X.map((x) => `import "${x}";`).join('\n'));
    for (const x of X) standIn!.answers.set(x, Y.map((y) => `import "${y}";`).join('\n'));
    for (const y of Y) standIn!.answers.set(y, 'export {};');
    await upload(w, 'mallory', pageNaming(M));
    await upload(w, 'bob', pageNaming(R));
    // Two hours later (past the collector's hour), bob takes mallory's tile beside his own; she takes hers away.
    const db = w.hub.context.server!.db;
    db.prepare('UPDATE tile_library_files SET at = ?').run(Date.now() - 2 * HOUR);
    const res = await w.api('PUT', '/api/workspace/snapshot/draft', {
      token: 'bob',
      body: { commit: 'abc1235', files: boardFiles({ 'widgets/todo/index.html': pageNaming(R), 'widgets/taken/index.html': pageNaming(M) }) },
    });
    expect(res.status, res.text).toBe(200);
    await w.hub.context.libraries.settled();
    await upload(w, 'mallory', pageNaming());
    await w.hub.context.libraries.collect();
    expect(db.prepare('SELECT state FROM tile_library_files WHERE path = ?').get(P2)).toEqual({ state: 'kept' });
    expect((await mirror(w, P2)).status).toBe(200);
    expect(db.prepare("SELECT COUNT(*) AS n FROM tile_library_files WHERE state = 'kept'").get()).toEqual({ n: 3 + 1 + 50 + 50 });
    expect(await libraryProblems(w, 'bob')).toEqual([]);
  }, 60_000);
});

describe("what an account's previews keep has a bound of its own", () => {
  it('over it nothing more is fetched for previews, and the preview says so; its own tiles still get theirs', async () => {
    const w = await start({ previewFiles: 1 }, ['alice']);
    const scripts = ['/npm/one@1.0.0/one.js', '/npm/two@1.0.0/two.js'];
    for (const p of scripts) standIn!.answers.set(p, `window.x = '${p}';`);
    const page = `<!doctype html><html><head><meta charset="utf-8">${scripts.map((p) => `<script src="${at(p)}"></script>`).join('')}</head><body><p>Tally preview</p></body></html>\n`;
    const files = [
      { path: 'index.html', content: page },
      { path: 'widget.json', content: JSON.stringify({ version: 1, title: 'Tally', size: { w: 3, h: 2 }, dataVersion: 1 }) },
      { path: 'example.json', content: '{ "count": 3 }' },
    ];
    expect((await w.api('PUT', '/api/workspace/offers/tally', { token: 'alice', body: { commit: 'abc1234', files, hash: 'f'.repeat(64) } })).status).toBe(200);
    const open = async (): Promise<string> => {
      const prepared = await w.api('GET', '/api/library/prepared/tally?lang=en', { as: 'alice' });
      expect(prepared.status, prepared.text).toBe(200);
      const res = await w.hub.widgetApp.request(`${WIDGETS}${new URL(prepared.body.preview).pathname}`, { headers: { 'sec-fetch-dest': 'iframe' } });
      expect(res.status).toBe(200);
      const html = await res.text();
      await w.hub.context.libraries.settled();
      return html;
    };
    await open();
    expect(scripts.map(requested)).toEqual([1, 0]);
    // The next day (her day of previews anew), still over: what previews keep is no day's.
    w.hub.context.server!.db.prepare("DELETE FROM tile_library_days WHERE user_id = 'alice'").run();
    const again = await open();
    expect(scripts.map(requested)).toEqual([1, 0]);
    expect(again).toContain('Some scripts of this tile are not fetched for previews at the moment, so this preview shows it without them.');
    await upload(w, 'alice', page);
    expect(scripts.map(requested)).toEqual([1, 1]);
  });

  it("three days of previews keep no more than the previews' bytes; mirror list shows them beside the tiles' and orders by both", async () => {
    const w = await start({ accountBytes: 300, previewBytes: 200, previewDayBytes: 250 }, ['mallory', 'bob']);
    const db = w.hub.context.server!.db;
    const libraries = w.hub.context.libraries;
    const files = Array.from({ length: 6 }, (_, i) => `/gh/mallory/store@1.0.0/f${i}.js`);
    for (const f of files) standIn!.answers.set(f, `/*${'x'.repeat(96)}*/`);
    const helds: boolean[] = [];
    for (let day = 0; day < 3; day++) {
      helds.push(libraries.shown('mallory', pageNaming(files[2 * day]!, files[2 * day + 1]!)).held);
      await libraries.settled();
      db.prepare("DELETE FROM tile_library_days WHERE user_id = 'mallory'").run();
    }
    const kept = db.prepare("SELECT COUNT(*) AS n, SUM(bytes) AS bytes FROM tile_library_files WHERE state = 'kept'").get();
    expect(kept).toEqual({ n: 2, bytes: 200 });
    expect(helds).toEqual([false, true, true]);
    // Her own tile gets its file; bob's tile keeps more than her own, less than both of hers.
    const own = '/gh/mallory/store@1.0.0/own.js';
    standIn!.answers.set(own, `/*${'y'.repeat(96)}*/`);
    await upload(w, 'mallory', pageNaming(own));
    expect(requested(own)).toBe(1);
    const bobs = ['/npm/b1@1.0.0/b.js', '/npm/b2@1.0.0/b.js'];
    for (const p of bobs) standIn!.answers.set(p, `/*${'z'.repeat(96)}*/`);
    await upload(w, 'bob', pageNaming(...bobs));
    const report = libraryReport(db, Date.now(), 10, { ...libraries.bounds });
    expect(report.holders.map((h) => [h.user, h.files, h.bytes, h.preview.files, h.preview.bytes])).toEqual([
      ['mallory', 1, 100, 2, 200],
      ['bob', 2, 200, 0, 0],
    ]);
    // The command's bounds are the hub's own (the test's smaller ones are in code, which it does not see).
    const listed = admin(w, 'mirror', 'list');
    expect(listed.out).toMatch(/Holding the most \(own tiles: bound 1000 files, 64\.0 MB; previews: bound 250 files, 16\.0 MB\):\n {2}mallory {2}1 files, 0\.0 MB; previews 2 files, 0\.0 MB\n {2}bob {2}2 files, 0\.0 MB; previews 0 files, 0\.0 MB\n/);
  });
});

describe('the bytes of a blocked file are kept under no path', () => {
  it('the same file under another form of the path is fetched, not kept but blocked: 404, its tile told, both listed; unblock lifts both', async () => {
    const w = await start({}, ['mallory']);
    const db = w.hub.context.server!.db;
    const evil = '/gh/mallory/drainer@1.0.0/drain.js';
    const again = '/gh/Mallory/drainer@1.0.0/drain.js';
    for (const p of [evil, again]) standIn!.answers.set(p, 'stealEverything();');
    await upload(w, 'mallory', pageNaming(evil));
    const sha = (db.prepare('SELECT sha256 FROM tile_library_files WHERE path = ?').get(evil) as { sha256: string }).sha256;
    expect(admin(w, 'mirror', 'block', evil).code).toBe(0);
    expect(db.prepare('SELECT state, sha256 FROM tile_library_files WHERE path = ?').get(evil)).toEqual({ state: 'blocked', sha256: sha });
    await upload(w, 'mallory', pageNaming(again));
    expect(requested(again)).toBe(1);
    expect(db.prepare('SELECT state, sha256 FROM tile_library_files WHERE path = ?').get(again)).toEqual({ state: 'blocked', sha256: sha });
    expect(w.log).toContain(`library.blocked-bytes ${again}`);
    expect(fs.existsSync(path.join(w.dataDir, 'tile-libraries', sha))).toBe(false);
    const res = await mirror(w, again);
    expect([res.status, res.headers.get('cache-control')]).toEqual([404, 'no-store']);
    expect((await libraryProblems(w, 'mallory')).map((p) => [p.level, p.messageSaid?.code])).toEqual([['error', 'problem.library_blocked']]);
    expect(admin(w, 'mirror', 'list').out).toContain(`Blocked (2):\n  ${again}\n  ${evil}`);
    // Unblocked, both may be fetched again; her board fetches the one it names.
    const lifted = admin(w, 'mirror', 'unblock', evil);
    expect([lifted.code, lifted.err]).toEqual([0, `Unblocked ${again}, ${evil}: fetched again for whoever names them.`]);
    await w.api('GET', '/api/board', { as: 'mallory' });
    await w.hub.context.libraries.settled();
    expect((await mirror(w, again)).status).toBe(200);
  });

  it('blocking a file blocks every other path kept with its bytes, and the bytes go', async () => {
    const w = await start({}, ['bob']);
    const one = '/npm/a@1.0.0/x.js';
    const two = '/npm/b@1.0.0/x.js';
    for (const p of [one, two]) standIn!.answers.set(p, 'same();');
    await upload(w, 'bob', pageNaming(one, two));
    for (const p of [one, two]) expect((await mirror(w, p)).status).toBe(200);
    const blocked = admin(w, 'mirror', 'block', one);
    expect(blocked.code).toBe(0);
    expect(blocked.err).toContain('its bytes are removed');
    expect(blocked.err).toContain(`Blocked with it, for having the same bytes: ${two}.`);
    for (const p of [one, two]) expect((await mirror(w, p)).status).toBe(404);
    expect(fs.readdirSync(path.join(w.dataDir, 'tile-libraries'))).toEqual([]);
  });
});
