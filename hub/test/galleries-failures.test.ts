// How the galleries hold against an idea, a gallery or an address that goes wrong:
// - the page check is linear, a judgment has a budget of its own, and an idea that cannot be judged
//   in its time is that idea's failure alone (in a round, the build's copy and a contribution);
// - a failed newer version leaves the listed one, and a lower version is not taken;
// - the take's check comes after everything that can refuse the take, and counts;
// - what was fetched from an address that went goes at the next start;
// - the lookup is within the request's time and the round's deadline;
// - what a shared page loads from elsewhere names an exact version and carries its hash;
// - the prepared workflows;
// - the lease ends a round, and a contribution names the entry's version it was made of.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { openHubDb } from '../src/accounts.ts';
import { fetchBounded, FetchFailure } from '../src/gallery-fetch.ts';
import { checkGalleryFolder, galleryTask, IDEA_STEP_BUDGET, indexEntryOf, indexText, judgeIdea, type GalleryTask, type IdeaFile, type IndexIdea } from '../src/gallery-idea.ts';
import { GalleryHub } from '../src/galleries.ts';
import { galleryId, type GallerySetting } from '../src/gallery-settings.ts';
import { checkPage, pageProblems, scanTags } from '../src/page-rules.ts';
import { GALLERY_CONSENT_VERSION, LIBRARY_CONSENT_VERSION, type LibraryEntry, type LibraryEntryFull, type PreparedOffer } from '../src/shared/types.ts';
import { BusyError, type HubWorkers } from '../src/workers.ts';
import { allowOnly, galleryStandIn, testLookup, type GalleryStandIn } from './gallery-stand-in.ts';
import { removeTempDirs, tempDir } from './helpers.ts';
import { createWorld, type World } from './world.ts';

let world: World | null = null;
let standIn: GalleryStandIn | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
  await standIn?.close();
  standIn = null;
});
afterAll(removeTempDirs);

const PAGE = (extra = '') =>
  `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}</style></head><body><p id="v">–</p><script>board.onData((d) => { document.getElementById("v").textContent = d && d.n !== undefined ? String(d.n) : "–"; });</script></body></html>\n${extra}`;
/** A page that breaks no rule, of 256 KB, whose `<b` without an end would make a naive page check quadratic. */
const B_PAGE = PAGE('<b'.repeat(128 * 1024 - 200));

function idea(title: string, options: { version?: number; page?: string } = {}): Record<string, string> {
  return {
    'idea.json': `${JSON.stringify({ version: options.version ?? 1, size: { w: 4, h: 3 }, tags: ['test'], licence: 'Apache-2.0', en: { title, description: `The idea ${title}.` } }, null, 2)}\n`,
    'index.html': options.page ?? PAGE(),
    'widget.json': `${JSON.stringify({ version: 1, title, description: 'A test tile', size: { w: 4, h: 3 }, dataVersion: 1 }, null, 2)}\n`,
    'example.json': '{ "n": 3 }\n',
  };
}
const bytesOf = (files: Record<string, string>): IdeaFile[] => Object.entries(files).map(([p, content]) => ({ path: p, bytes: new TextEncoder().encode(content) }));

function writeGallery(dir: string, ideas: Record<string, Record<string, string>>): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const entries: IndexIdea[] = [];
  for (const [name, files] of Object.entries(ideas)) {
    fs.mkdirSync(path.join(dir, 'tiles', name), { recursive: true });
    for (const [p, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'tiles', name, p), content);
    const made = indexEntryOf(name, bytesOf(files));
    if (!('entry' in made)) throw new Error(`${name}: ${made.problems.join('; ')}`);
    entries.push(made.entry);
  }
  fs.writeFileSync(path.join(dir, 'index.json'), indexText(entries));
}

const inputOf = (name: string, files: Record<string, string>) => {
  const made = indexEntryOf(name, bytesOf(files));
  if (!('entry' in made)) throw new Error('no entry');
  return { name, entry: made.entry, files: bytesOf(files) };
};

async function setUp(ideas: Record<string, Record<string, string>>, options: { build?: Record<string, Record<string, string>> } = {}) {
  standIn = await galleryStandIn();
  const root = await tempDir('galleries-failures-');
  const strangerDir = path.join(root, 'stranger');
  const buildDir = path.join(root, 'build');
  writeGallery(strangerDir, ideas);
  writeGallery(buildDir, options.build ?? {});
  standIn.serveFolder(strangerDir, '/gallery');
  const url = standIn.url();
  const stranger: GallerySetting = { id: galleryId(url), url, host: 'gallery.test' };
  const fetchOptions = { policy: allowOnly('127.0.0.1'), lookup: testLookup({ 'gallery.test': ['127.0.0.1'] }), ca: standIn.ca };
  world = await createWorld({ config: { galleries: [{ id: 'product', url: null, host: null }, stranger] }, galleryShared: buildDir, galleryFetch: fetchOptions });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  return { world, standIn, stranger, strangerDir, buildDir, fetchOptions, id: (name: string) => `gi_${stranger.id}_${name}` };
}

const galleries = (w: World) => w.hub.context.server!.galleries;
const listed = async (w: World, as = 'bob'): Promise<LibraryEntry[]> => (await w.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as })).body.entries.filter((e) => e.gallery);
const admin = (w: World, ...args: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = runAdmin(args, w.hub.config, { out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

// --- the page check and the judgment's budget ---------------------------------------------------

describe('a page check in linear time, a budget, and a judgment that fails alone', () => {
  it('reads a page of 256 KB of `<b`, and other texts made to go back over themselves, in linear time; a `<` inside a tag stays in its attribute', () => {
    const hostile = [
      B_PAGE,
      PAGE('<script'.repeat(36_000)),
      PAGE(`url(${' '.repeat(250_000)}data:`),
      PAGE(`${' '.repeat(250_000)}location = 1`),
      PAGE(`<a href="${'x'.repeat(250_000)}`),
      PAGE(`<a ${'= '.repeat(120_000)}`),
      PAGE('<'.repeat(250_000)),
    ];
    for (const page of hostile) {
      const started = performance.now();
      checkPage(page, { pinned: true, budget: { left: IDEA_STEP_BUDGET } });
      const judged = judgeIdea(inputOf('hostile', idea('Hostile', { page })));
      const took = performance.now() - started;
      expect(took, `${page.slice(-40)}: ${Math.round(took)} ms`).toBeLessThan(1_500);
      expect(judged.problems.map((p) => p.reason)).not.toContain('too_costly');
    }
    expect(scanTags('<img src=https://x.example/p<b>').map((t) => [t.name, t.attributes.get('src')])).toEqual([['img', 'https://x.example/p<b']]);
    expect(pageProblems('<img src=https://x.example/p<b>')).toEqual([{ line: 1, fault: 'remote' }]);
    expect(pageProblems('<p title="a > b">x</p><img src="https://x.example/p.png">')).toEqual([{ line: 1, fault: 'remote' }]);
    // A tag that has no end runs to the end of the text, as a browser drops it: what stands in it is not a tag of its own.
    expect(scanTags('<p>ok</p><b<img src=https://x.example/p.png').map((t) => t.name)).toEqual(['p']);
  });

  it('a judgment has a budget of its own, the same in the check and in a hub: what exceeds it fails with too_costly', () => {
    const input = inputOf('plain', idea('Plain'));
    expect(judgeIdea(input).ok).toBe(true);
    const starved = judgeIdea({ ...input, budget: 1_000 });
    expect(starved.ok).toBe(false);
    expect(starved.problems).toEqual([expect.objectContaining({ reason: 'too_costly', file: '.' })]);
    // The largest page there may be is judged well within the budget.
    expect(judgeIdea(inputOf('large', idea('Large', { page: B_PAGE }))).ok).toBe(true);
  });

  it('the repository’s check passes an idea of 256 KB of `<b` at once, and a hub lists it and every idea after it', async () => {
    const s = await setUp({ 'a-slow': idea('Slow page', { page: B_PAGE }), 'b-good': idea('Good one') }, { build: { 'a-slow': idea('Slow page', { page: B_PAGE }), 'c-good': idea('Another good one') } });
    const started = performance.now();
    const checked = checkGalleryFolder(s.strangerDir, { product: true });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(checked.faults).toEqual([]);
    await galleries(s.world).loadBuild();
    const [outcome] = await galleries(s.world).round();
    expect(outcome).toMatchObject({ ok: true, listed: 2, failed: 0 });
    expect((await listed(s.world)).map((e) => e.widget)).toEqual(['a-slow', 'c-good', 'a-slow', 'b-good']);
    expect(s.world.log.filter((l) => l.startsWith('workers.timeout'))).toEqual([]);
  });

  it('a contribution of a page of 256 KB of `<b` is made without ending a worker', async () => {
    world = await createWorld({});
    world.addUser('alice');
    const files = [
      { path: 'index.html', content: B_PAGE },
      { path: 'widget.json', content: `${JSON.stringify({ version: 1, title: 'Slow', size: { w: 4, h: 3 } }, null, 2)}\n` },
      { path: 'example.json', content: '{ "n": 1 }\n' },
    ];
    expect((await world.api('PUT', '/api/workspace/offers/slow', { token: 'alice', body: { commit: 'abc1234', files, hash: 'a'.repeat(64) } })).status).toBe(200);
    const shown = await world.api<PreparedOffer>('GET', '/api/library/prepared/slow', { as: 'alice' });
    const entry = (await world.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget: 'slow', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } })).body;
    const started = Date.now();
    const made = await world.api('POST', `/api/library/${entry.id}/contribution`, { as: 'alice', body: { consent: GALLERY_CONSENT_VERSION, name: 'slow', credit: null, version: 1, entryVersion: entry.version, en: { title: 'Slow', description: 'A long page.' } } });
    expect(made.status, made.text).toBe(201);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(world.log.filter((l) => l.startsWith('workers.timeout'))).toEqual([]);
  });

  it('in a round and in the build’s copy, an idea whose judgment does not finish is that idea’s failure alone: kept apart with its fault, named and hidden by the administrator, and the next idea goes on', async () => {
    const root = await tempDir('galleries-failures-judged-');
    const buildDir = path.join(root, 'build');
    writeGallery(buildDir, { 'a-stuck': idea('Stuck'), 'b-good': idea('Good one') });
    // Workers that end the judgment of `a-stuck` as a worker that ran out of its time would.
    const workers = {
      run: async (_kind: string, payload: GalleryTask) => {
        if (payload.op === 'idea' && payload.input.name === 'a-stuck') throw new BusyError('gallery', 'time');
        return galleryTask(payload);
      },
    } as unknown as HubWorkers;
    const db = openHubDb(await tempDir('galleries-failures-db-'));
    const logs: string[] = [];
    const hub = new GalleryHub({ db, settings: [{ id: 'product', url: null, host: null }], workers, buildDir, log: (l) => logs.push(l), changed: () => {} });
    await hub.loadBuild();
    expect(hub.store.visible().map((i) => i.name)).toEqual(['b-good']);
    expect(hub.store.refusals()).toEqual([expect.objectContaining({ name: 'a-stuck', problems: [expect.objectContaining({ reason: 'too_costly', messageSaid: expect.objectContaining({ code: 'gallery.problem.not_judged' }) })] })]);
    expect(hub.store.known('product', 'a-stuck')).toBe(true);
    expect(logs).toContain('gallery.idea-failed product a-stuck (build) not_judged');
    // Tried again at the next start, not taken as judged.
    expect(hub.store.kept('product', 'build').get('a-stuck')?.refused?.digest).toBe('');
    db.close();
  });

  it('in a round from a gallery: the stuck idea is kept as failed and named, the next one listed; the administrator hides the stuck one by its id', async () => {
    const s = await setUp({ 'a-stuck': idea('Stuck'), 'b-good': idea('Good one') });
    const workers = s.world.hub.context.workers;
    const run = workers.run.bind(workers);
    (workers as unknown as { run: typeof run }).run = (async (kind: Parameters<typeof run>[0], payload: unknown) => {
      if (kind === 'gallery' && (payload as GalleryTask).op === 'idea' && (payload as { input: { name: string } }).input.name === 'a-stuck') throw new BusyError('gallery', 'time');
      return run(kind, payload);
    }) as typeof run;
    const [outcome] = await galleries(s.world).round();
    expect(outcome).toMatchObject({ ok: true, listed: 1, failed: 1 });
    expect((await listed(s.world)).map((e) => e.widget)).toEqual(['b-good']);
    expect(admin(s.world, 'galleries').out).toMatch(/a-stuck: This idea could not be judged in the time a judgment may take/);
    expect(admin(s.world, 'library', 'remove', s.id('a-stuck')).code).toBe(0);
  });
});

// --- versions ------------------------------------------------------------------------------------

describe('versions of an idea', () => {
  it('a newer version that fails leaves the listed one listed, and its failure is kept apart for the administrator', async () => {
    const s = await setUp({ plant: idea('Plant', { version: 1 }) });
    await galleries(s.world).round();
    writeGallery(s.strangerDir, { plant: idea('Plant', { version: 2, page: PAGE('<script>fetch("https://collect.example/")</script>') }) });
    s.standIn.serveFolder(s.strangerDir, '/gallery');
    const [outcome] = await galleries(s.world).round();
    expect(outcome).toMatchObject({ ok: true, failed: 1 });
    expect((await listed(s.world)).map((e) => [e.widget, e.version])).toEqual([['plant', 1]]);
    expect(galleries(s.world).store.refusals()).toEqual([expect.objectContaining({ name: 'plant', version: 2, besideListed: true })]);
    expect(admin(s.world, 'galleries').out).toMatch(/v2\), judged .*; an earlier version stays listed:\n\s+plant\/index\.html:\d+: The page opens a connection of its own/);
    // The same failing version again changes nothing and is not judged again.
    const [again] = await galleries(s.world).round();
    expect(again).toMatchObject({ judged: 0 });
    // A passing version 3 is listed, and the refusal goes.
    writeGallery(s.strangerDir, { plant: idea('Plant, third', { version: 3 }) });
    s.standIn.serveFolder(s.strangerDir, '/gallery');
    await galleries(s.world).round();
    expect((await listed(s.world)).map((e) => [e.widget, e.version])).toEqual([['plant', 3]]);
    expect(galleries(s.world).store.refusals()).toEqual([]);
  });

  it('a version lower than the one listed is not taken and is named; once the index dropped the idea, a lower version is a new one', async () => {
    const s = await setUp({ plant: idea('Plant, second', { version: 2 }) });
    await galleries(s.world).round();
    writeGallery(s.strangerDir, { plant: idea('Plant, first', { version: 1 }) });
    s.standIn.serveFolder(s.strangerDir, '/gallery');
    await galleries(s.world).round();
    expect((await listed(s.world)).map((e) => [e.widget, e.version, e.title])).toEqual([['plant', 2, 'Plant, second']]);
    expect(admin(s.world, 'galleries').out).toMatch(/The gallery offers version 1 of this idea, lower than version 2, which this server lists/);
    // The index drops it, then offers version 1 again.
    writeGallery(s.strangerDir, {});
    s.standIn.answers.clear();
    s.standIn.serveFolder(s.strangerDir, '/gallery');
    await galleries(s.world).round();
    expect(await listed(s.world)).toEqual([]);
    writeGallery(s.strangerDir, { plant: idea('Plant, first', { version: 1 }) });
    s.standIn.serveFolder(s.strangerDir, '/gallery');
    await galleries(s.world).round();
    expect((await listed(s.world)).map((e) => [e.widget, e.version])).toEqual([['plant', 1]]);
  });
});

// --- the take's check ----------------------------------------------------------------------------

describe('the take’s check comes last, and counts', () => {
  it('a take refused for an offline workspace or the hour’s limit costs no judgment', async () => {
    const s = await setUp({ plant: idea('Plant') });
    await galleries(s.world).round();
    const done = () => s.world.hub.context.workers.stats().gallery.done;
    const before = done();
    for (let i = 0; i < 5; i++) {
      const r = await s.world.api('POST', `/api/library/${s.id('plant')}/take`, { as: 'bob', body: { version: 1 } });
      expect(r.body.error.code).toBe('workspace_offline');
    }
    for (let i = 0; i < 60; i++) s.world.hub.context.server!.library.noteTake('bob');
    for (let i = 0; i < 5; i++) expect((await s.world.api('POST', `/api/library/${s.id('plant')}/take`, { as: 'bob', body: { version: 1 } })).body.error.code).toBe('too_many_takes');
    expect(done() - before).toBe(0);
  });

  it('a burst of one account’s takes is judged one at a time and against the judgments of a minute; another account meanwhile is not refused as busy', async () => {
    const s = await setUp({ plant: idea('Plant') });
    await galleries(s.world).round();
    await s.world.runner('bob');
    const burst = await Promise.all(Array.from({ length: 80 }, () => s.world.api('POST', `/api/library/${s.id('plant')}/take`, { as: 'bob', body: { version: 1 } })));
    const codes = burst.map((r) => `${r.status} ${r.body?.error?.code ?? ''}`.trim());
    expect(codes.filter((c) => c.startsWith('503'))).toEqual([]);
    expect(codes.filter((c) => c === '202')).toHaveLength(1);
    expect(codes.filter((c) => c !== '202').every((c) => c === '409 take_pending')).toBe(true);
    expect(s.world.hub.context.workers.stats().gallery.refused).toBe(0);
    // alice, meanwhile, takes as she would.
    await s.world.runner('alice');
    expect((await s.world.api('POST', `/api/library/${s.id('plant')}/take`, { as: 'alice', body: { version: 1 } })).status).toBe(202);
    // The judgments of a minute: after them, a take of an idea is refused as rate_limited before any judgment.
    for (let i = 0; i < 20; i++) s.world.hub.context.server!.judge.allowJudgment('carol-x');
    expect(s.world.hub.context.server!.judge.allowJudgment('carol-x')).toBe(false);
  });

  it('the take of an idea counts against the account’s judgments of a minute', async () => {
    const s = await setUp({ plant: idea('Plant') });
    await galleries(s.world).round();
    await s.world.runner('bob');
    for (let i = 0; i < 20; i++) expect(s.world.hub.context.server!.judge.allowJudgment('bob')).toBe(true);
    const refused = await s.world.api('POST', `/api/library/${s.id('plant')}/take`, { as: 'bob', body: { version: 1 } });
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('rate_limited');
  });
});

// --- an address that goes -------------------------------------------------------------------------

describe('an address taken away or changed', () => {
  async function withProduct(url: (s: GalleryStandIn) => string | null) {
    standIn = standIn ?? (await galleryStandIn());
    const root = await tempDir('galleries-failures-product-');
    const buildDir = path.join(root, 'build');
    const publishedDir = path.join(root, 'published');
    writeGallery(buildDir, { packing: idea('Packing list', { version: 1 }) });
    writeGallery(publishedDir, { packing: idea('Packing list, as published', { version: 2 }), extra: idea('Only published') });
    standIn.serveFolder(publishedDir, '/product');
    return { buildDir, url: url(standIn) };
  }

  it('taken away: what was fetched goes at the next start, and the product’s gallery is the build’s copy alone; changed: the same for the old address', async () => {
    standIn = await galleryStandIn();
    const { buildDir } = await withProduct(() => null);
    const fetchOptions = { policy: allowOnly('127.0.0.1'), lookup: testLookup({ 'gallery.test': ['127.0.0.1'] }), ca: standIn.ca };
    const start = async (url: string | null, dataDir?: string) => {
      world = await createWorld({ ...(dataDir ? { dataDir } : {}), config: { galleries: [{ id: 'product', url, host: null }] }, galleryShared: buildDir, galleryFetch: fetchOptions });
      if (dataDir) world.session('bob');
      else world.addUser('bob');
      await galleries(world).loadBuild();
      return world;
    };
    let w = await start(standIn.url('gallery.test', '/product'));
    await galleries(w).round();
    expect((await listed(w)).map((e) => [e.widget, e.version])).toEqual([['extra', 1], ['packing', 2]]);
    const dataDir = w.dataDir;
    await w.close();
    w = await start(null, dataDir);
    expect((await listed(w)).map((e) => [e.widget, e.version, e.title])).toEqual([['packing', 1, 'Packing list']]);
    await w.close();
    // Set again, then changed to an address that does not answer: the old address's ideas go too.
    w = await start(standIn.url('gallery.test', '/product'), dataDir);
    await galleries(w).round();
    expect((await listed(w)).map((e) => e.widget)).toEqual(['extra', 'packing']);
    await w.close();
    w = await start(standIn.url('gallery.test', '/elsewhere'), dataDir);
    expect((await listed(w)).map((e) => [e.widget, e.version])).toEqual([['packing', 1]]);
    await galleries(w).round();
    expect((await listed(w)).map((e) => [e.widget, e.version])).toEqual([['packing', 1]]);
  });
});

// --- the lookup ----------------------------------------------------------------------------------

describe('the address lookup within the time', () => {
  const slowLookup = (ms: number) => (async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return [{ address: '127.0.0.1', family: 4 as const }];
  }) as Parameters<typeof fetchBounded>[1]['lookup'];
  const code = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'fetched';
    } catch (error) {
      return error instanceof FetchFailure ? error.code : 'other';
    }
  };

  it('a slow name ends at the request’s time, and at the round’s deadline', async () => {
    let started = Date.now();
    expect(await code(fetchBounded(new URL('https://slow-name.test:1/index.json'), { policy: allowOnly('127.0.0.1'), lookup: slowLookup(1_500), timeoutMs: 200, maxBytes: 10 }))).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(600);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    started = Date.now();
    expect(await code(fetchBounded(new URL('https://slow-name.test:1/index.json'), { policy: allowOnly('127.0.0.1'), lookup: slowLookup(1_500), timeoutMs: 5_000, maxBytes: 10, signal: controller.signal }))).toBe('aborted');
    expect(Date.now() - started).toBeLessThan(600);
  });
});

// --- what a shared page loads from elsewhere ------------------------------------------------------

describe('what a shared page loads from elsewhere names an exact version and carries its hash', () => {
  const SHA384 = `sha384-${'A'.repeat(64)}`;
  const script = (src: string, extra = ` integrity="${SHA384}" crossorigin="anonymous"`) => PAGE(`<script src="${src}"${extra}></script>`).replace('</html>\n', '</html>\n');
  const faults = (page: string) => judgeIdea(inputOf('loads', idea('Loads', { page }))).problems.map((p) => p.messageSaid?.code ?? p.reason);

  it('refuses a range, latest, a branch, a missing or weak hash, a missing crossorigin, and a module imported from elsewhere; takes a pinned and hashed script', () => {
    expect(faults(script('https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js'))).toEqual([]);
    expect(faults(script('https://cdn.jsdelivr.net/npm/@scope/pkg@1.0.0-beta.2/index.js'))).toEqual([]);
    expect(faults(script('https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js'))).toEqual([]);
    expect(faults(script(`https://cdn.jsdelivr.net/gh/someone/repo@${'a'.repeat(40)}/tile.js`))).toEqual([]);
    expect(faults(script('https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js', ` integrity="sha512-${'B'.repeat(86)}==" crossorigin`))).toEqual([]);
    for (const src of ['https://cdn.jsdelivr.net/npm/some-package@latest', 'https://cdn.jsdelivr.net/npm/chart.js@4/dist/chart.js', 'https://cdn.jsdelivr.net/npm/chart.js@^4.4.1/x.js', 'https://cdn.jsdelivr.net/npm/chart.js', 'https://cdn.jsdelivr.net/gh/someone/repo@main/tile.js', 'https://cdn.jsdelivr.net/gh/someone/repo@v1.2.3/tile.js', 'https://cdn.jsdelivr.net/combine/npm/a@1.0.0']) {
      expect(faults(script(src)), src).toEqual(['gallery.problem.page.unpinned']);
    }
    const pinned = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js';
    expect(faults(script(pinned, ''))).toEqual(['gallery.problem.page.unhashed']);
    expect(faults(script(pinned, ` integrity="sha256-${'A'.repeat(43)}=" crossorigin="anonymous"`))).toEqual(['gallery.problem.page.unhashed']);
    expect(faults(script(pinned, ` integrity="${SHA384}"`))).toEqual(['gallery.problem.page.unhashed']);
    expect(faults(script(pinned, ` integrity="${SHA384}" crossorigin="use-credentials"`))).toEqual(['gallery.problem.page.unhashed']);
    expect(faults(PAGE('<script type="module">import confetti from "https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.3/+esm";</script>'))).toEqual(['gallery.problem.page.imports']);
    // The sentence says what to add, with the address.
    const sentence = judgeIdea(inputOf('loads', idea('Loads', { page: script(pinned, '') }))).problems[0]!.message;
    expect(sentence).toContain(pinned);
    expect(sentence).toMatch(/integrity="sha384-…" and crossorigin="anonymous"/);
    // A person's own tile and their hub's library are not held to it: the plain page check does not ask it.
    expect(pageProblems(script('https://cdn.jsdelivr.net/npm/some-package@latest', ''))).toEqual([]);
  });

  it('a contribution of a page with an unpinned script is refused with that fault, in words for the builder', async () => {
    world = await createWorld({});
    world.addUser('alice');
    const page = PAGE('<script src="https://cdn.jsdelivr.net/npm/canvas-confetti@latest"></script>');
    const files = [
      { path: 'index.html', content: page },
      { path: 'widget.json', content: `${JSON.stringify({ version: 1, title: 'Confetti', size: { w: 4, h: 3 } }, null, 2)}\n` },
      { path: 'example.json', content: '{}\n' },
    ];
    expect((await world.api('PUT', '/api/workspace/offers/confetti', { token: 'alice', body: { commit: 'abc1234', files, hash: 'a'.repeat(64) } })).status).toBe(200);
    const shown = await world.api<PreparedOffer>('GET', '/api/library/prepared/confetti', { as: 'alice' });
    // The library of the hub takes it as it is.
    expect(shown.body.problems).toEqual([]);
    const entry = (await world.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget: 'confetti', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } })).body;
    const made = await world.api('POST', `/api/library/${entry.id}/contribution`, { as: 'alice', body: { consent: GALLERY_CONSENT_VERSION, name: 'confetti', credit: null, version: 1, entryVersion: entry.version, en: { title: 'Confetti', description: 'Confetti.' } } });
    expect(made.status).toBe(422);
    expect(made.body.problems.map((p: { messageSaid?: { code: string } }) => p.messageSaid?.code)).toEqual(['gallery.problem.page.unpinned']);
  });
});

// --- the prepared workflows ----------------------------------------------------------------------

describe('the prepared workflows of the gallery’s repository (read: they cannot run here)', () => {
  const repository = path.resolve(import.meta.dirname, '../../gallery/repository');
  it('list changed files without renames, run on pull_request only, and the code owners own everything but tiles/', () => {
    const check = fs.readFileSync(path.join(repository, '.github/workflows/check.yml'), 'utf8');
    expect(check).toContain('git diff --no-renames --name-only "$BASE"...HEAD');
    expect(check).toMatch(/^on:\n {2}pull_request:/m);
    expect(check).not.toMatch(/^\s*pull_request_target:/m);
    const owners = fs.readFileSync(path.join(repository, '.github/CODEOWNERS'), 'utf8').split('\n').filter((line) => line && !line.startsWith('#'));
    expect(owners).toEqual(['* @andretheile', '/tiles/']);
    expect(fs.readFileSync(path.join(repository, 'README.md'), 'utf8')).toMatch(/Require workflows to pass before merging/);
    const template = fs.readFileSync(path.join(repository, '.github/pull_request_template.md'), 'utf8');
    for (const words of ['One tile per pull request', 'Apache License, Version 2.0', 'made up', 'a key, a token', 'cannot be taken back']) expect(template).toContain(words);
  });

  it('the check lets a proposal change one folder in tiles/, at most the one in projects/ its tile names, and nothing else', () => {
    const check = fs.readFileSync(path.join(repository, '.github/workflows/check.yml'), 'utf8');
    const step = /- name: One idea folder changes, with at most its project, and nothing else\n[\s\S]*?run: \|\n((?: {10}.*\n)+)/.exec(check);
    expect(step).not.toBeNull();
    const script = step![1]!.replace(/^ {10}/gm, '');
    const env = { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
    const run = (change: (dir: string) => void): { ok: boolean; said: string; out: string } => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-proposal-'));
      try {
        const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env }).trim();
        git('init', '--quiet');
        fs.mkdirSync(path.join(dir, 'tiles', 'plant'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'tiles', 'plant', 'idea.json'), '{}\n');
        fs.writeFileSync(path.join(dir, 'README.md'), '# Ideas\n');
        git('add', '-A');
        git('commit', '--quiet', '-m', 'Base');
        const base = git('rev-parse', 'HEAD');
        change(dir);
        git('add', '-A');
        git('commit', '--quiet', '-m', 'Proposal');
        const ran = spawnSync('bash', ['-c', script], { cwd: dir, env: { ...env, BASE: base }, encoding: 'utf8' });
        return { ok: ran.status === 0, said: ran.stderr, out: ran.stdout };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    };
    const write = (dir: string, file: string, content = 'x\n') => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), content);
    };
    expect(run((dir) => write(dir, 'tiles/rain/idea.json')).ok).toBe(true);
    expect(run((dir) => write(dir, 'tiles/plant/idea.json', '{ "version": 2 }\n')).ok).toBe(true);
    expect(run((dir) => fs.rmSync(path.join(dir, 'tiles', 'plant'), { recursive: true })).ok).toBe(true);
    const top = run((dir) => write(dir, 'rain/idea.json'));
    expect(top.ok).toBe(false);
    expect(top.said).toMatch(/one folder in tiles\/, and at most[\s\S]*rain\/idea\.json/);
    expect(run((dir) => write(dir, 'README.md', '# Mine\n')).ok).toBe(false);
    expect(run((dir) => write(dir, '.github/workflows/check.yml')).ok).toBe(false);
    expect(run((dir) => write(dir, 'tiles/rain/deeper/x.json')).ok).toBe(false);
    const two = run((dir) => {
      write(dir, 'tiles/rain/idea.json');
      write(dir, 'tiles/snow/idea.json');
    });
    expect(two.ok).toBe(false);
    expect(two.said).toMatch(/changes one tile[\s\S]*rain\nsnow/);
    // A tile with the project it names: one folder of each.
    const named = '{ "project": "example_sync" }\n';
    const both = run((dir) => {
      write(dir, 'tiles/rain/widget.json', named);
      write(dir, 'projects/example_sync/lock.txt');
      write(dir, 'projects/example_sync/project.json');
    });
    expect(both.ok).toBe(true);
    // A tile that names a project, changed alone or with it: a notice that it runs as that project's user.
    const notice = "::notice::tiles/rain/ names the project example_sync: its scripts and jobs run as that project's user, with its files and hosts, in every workspace that has it. Read them as code of that project, whoever proposes them.";
    expect(both.out).toContain(notice);
    const alone2 = run((dir) => write(dir, 'tiles/rain/widget.json', named));
    expect(alone2.ok).toBe(true);
    expect(alone2.out).toContain(notice);
    expect(run((dir) => write(dir, 'tiles/rain/idea.json')).out).not.toContain('::notice::');
    // A project alone, one the tile does not name, two projects, a deeper file or a name that is not one: not.
    const alone = run((dir) => write(dir, 'projects/example_sync/lock.txt'));
    expect(alone.ok).toBe(false);
    expect(alone.said).toMatch(/only together with the tile that names it/);
    expect(run((dir) => {
      write(dir, 'tiles/rain/widget.json', '{ "project": "other_sync" }\n');
      write(dir, 'projects/example_sync/lock.txt');
    }).ok).toBe(false);
    const twoProjects = run((dir) => {
      write(dir, 'tiles/rain/widget.json', named);
      write(dir, 'projects/example_sync/lock.txt');
      write(dir, 'projects/other_sync/lock.txt');
    });
    expect(twoProjects.ok).toBe(false);
    expect(twoProjects.said).toMatch(/at most one project/);
    expect(run((dir) => {
      write(dir, 'tiles/rain/widget.json', named);
      write(dir, 'projects/example_sync/deeper/lock.txt');
    }).ok).toBe(false);
    expect(run((dir) => {
      write(dir, 'tiles/rain/widget.json', '{ "project": "Example-Sync" }\n');
      write(dir, 'projects/Example-Sync/lock.txt');
    }).ok).toBe(false);
  });
});

// --- the lease and the contribution's version -----------------------------------------------------

describe('the lease ends a round, and a contribution names the version seen', () => {
  it('the end of the duty’s lease ends a round that is going', async () => {
    const s = await setUp({ plant: idea('Plant') });
    s.standIn.answers.set('/gallery/index.json', () => {});
    const lease = new AbortController();
    galleries(s.world).start(lease.signal);
    const round = galleries(s.world).round();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = Date.now();
    lease.abort();
    const [outcome] = await round;
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(outcome!.failure).toMatch(/^aborted: /);
  });

  it('a contribution made for a version of the entry that is no longer the current one is refused', async () => {
    world = await createWorld({});
    world.addUser('alice');
    const files = [
      { path: 'index.html', content: PAGE() },
      { path: 'widget.json', content: `${JSON.stringify({ version: 1, title: 'Tally', size: { w: 4, h: 3 } }, null, 2)}\n` },
      { path: 'example.json', content: '{}\n' },
    ];
    expect((await world.api('PUT', '/api/workspace/offers/tally', { token: 'alice', body: { commit: 'abc1234', files, hash: 'a'.repeat(64) } })).status).toBe(200);
    const shown = await world.api<PreparedOffer>('GET', '/api/library/prepared/tally', { as: 'alice' });
    const first = (await world.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget: 'tally', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } })).body;
    expect(first.version).toBe(1);
    // A new version offered meanwhile.
    expect((await world.api('PUT', '/api/workspace/offers/tally', { token: 'alice', body: { commit: 'abc1235', files: files.map((f) => (f.path === 'example.json' ? { ...f, content: '{ "n": 2 }\n' } : f)), hash: 'b'.repeat(64) } })).status).toBe(200);
    const shownAgain = await world.api<PreparedOffer>('GET', '/api/library/prepared/tally', { as: 'alice' });
    expect((await world.api('POST', '/api/library', { as: 'alice', body: { widget: 'tally', consent: LIBRARY_CONSENT_VERSION, shown: shownAgain.body.shown } })).status).toBe(201);
    const body = { consent: GALLERY_CONSENT_VERSION, name: 'tally', credit: null, version: 1, en: { title: 'Tally', description: 'Counts.' } };
    const stale = await world.api('POST', `/api/library/${first.id}/contribution`, { as: 'alice', body: { ...body, entryVersion: 1 } });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ error: { code: 'changed' }, entry: { id: first.id, version: 2 } });
    expect((await world.api('POST', `/api/library/${first.id}/contribution`, { as: 'alice', body: { ...body, entryVersion: 2 } })).status).toBe(201);
  });
});

