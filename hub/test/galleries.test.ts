// Tile ideas shared through galleries, on the hub, with a gallery served by a stand-in: its ideas
// listed with their source, searched, previewed and taken, into a workspace and into a board on the
// hub, a script only after it was seen; ideas that fail (a file that does not match its hash, a page
// that fails the page check, a manifest an entry may not have, an
// address, something that looks like a key) left out and named to the administrator; a gallery that
// is gone, slow, too large, redirecting or at a private address changing nothing and stopping
// nothing; the build's own ideas with no gallery reachable, and a fetched higher version replacing
// the build's; hiding an idea and a gallery; the settings.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { takenHash } from '../../rules/taken.ts';
import { runAdmin } from '../src/admin-commands.ts';
import { loadConfig } from '../src/config.ts';
import { indexEntryOf, indexText, type IdeaFile, type IndexIdea } from '../src/gallery-idea.ts';
import { galleryId, parseGalleries, type GallerySetting } from '../src/gallery-settings.ts';
import { seedHubBoard } from '../src/hub-board.ts';
import type { GalleryFetchOptions } from '../src/galleries.ts';
import { PUBLIC_ONLY } from '../src/net-guard.ts';
import { GALLERY_IDEA_ID_PATTERN, type LibraryEntry, type LibraryEntryFull } from '../src/shared/types.ts';
import { Database } from '../src/sqlite-db.ts';
import { allowOnly, galleryStandIn, testLookup, type GalleryStandIn } from './gallery-stand-in.ts';
import { idFor, removeTempDirs, tempDir, waitFor } from './helpers.ts';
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

// --- ideas as a gallery holds them -------------------------------------------------------------------

const PAGE = (field: string, extra = '') =>
  `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;color:var(--board-fg);background:var(--board-surface)}</style></head><body><p id="v">–</p>${extra}<script>board.onData((d) => { document.getElementById("v").textContent = d && d.${field} !== undefined ? String(d.${field}) : "–"; });</script></body></html>\n`;

interface IdeaOptions {
  version?: number;
  title?: string;
  description?: string;
  de?: { title: string; description: string } | null;
  manifest?: Record<string, unknown>;
  page?: string;
  example?: string;
  credit?: string;
  extra?: Record<string, string>;
  tags?: string[];
}

/** An idea's files, idea.json among them. */
function idea(options: IdeaOptions = {}): Record<string, string> {
  const title = options.title ?? 'Plant round';
  const manifest = options.manifest ?? { version: 1, title, description: 'Which plants want water today', size: { w: 4, h: 3 }, dataVersion: 1 };
  const card: Record<string, unknown> = {
    version: options.version ?? 1,
    size: (manifest.size as { w: number; h: number } | undefined) ?? { w: 4, h: 3 },
    tags: options.tags ?? ['plants'],
    ...(options.credit ? { credit: options.credit } : {}),
    licence: 'Apache-2.0',
    en: { title, description: options.description ?? 'Each plant with how often it needs water, and today’s round at the top.' },
  };
  if (options.de !== null) card.de = options.de ?? { title: 'Gießrunde', description: 'Jede Pflanze mit ihrem Rhythmus, und die Runde von heute oben.' };
  return {
    'idea.json': `${JSON.stringify(card, null, 2)}\n`,
    'index.html': options.page ?? PAGE('plants'),
    'widget.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'example.json': options.example ?? '{ "plants": 3 }\n',
    ...options.extra,
  };
}

const bytesOf = (files: Record<string, string>): IdeaFile[] => Object.entries(files).map(([p, content]) => ({ path: p, bytes: new TextEncoder().encode(content) }));

/**
 * Writes a gallery's folder: each idea's files and index.json, whose entries `tamper` may change
 * afterwards (an index that names another hash than its file has).
 */
function writeGallery(dir: string, ideas: Record<string, Record<string, string>>, tamper: (entries: IndexIdea[]) => void = () => {}): void {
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
  tamper(entries);
  fs.writeFileSync(path.join(dir, 'index.json'), indexText(entries));
}

const SCRIPT = "#!/usr/bin/env node\nconst res = await fetch('https://api.open-meteo.com/v1/forecast?latitude=52.5');\nconsole.log(await res.text());\n";
const WITH_SCRIPT = idea({
  title: 'Rain today',
  manifest: { version: 1, title: 'Rain today', size: { w: 3, h: 2 }, dataVersion: 1, refresh: { command: './refresh.mjs', every: '1h' } },
  extra: { 'refresh.mjs': SCRIPT },
  tags: ['weather', 'rain'],
});

/** The ideas of the stranger's gallery: two that pass, and one for each kind of idea that must not. */
function strangerIdeas(): Record<string, Record<string, string>> {
  return {
    'plant-round': idea({ credit: 'Ann Gardner' }),
    'rain-today': WITH_SCRIPT,
    'wrong-hash': idea({ title: 'Wrong hash' }),
    'breaks-page': idea({ title: 'Breaks the page rules', page: PAGE('n', '<script>fetch("https://collect.example/x");</script>') }),
    'with-queries': idea({ title: 'Queries', manifest: { version: 1, title: 'Queries', size: { w: 4, h: 3 }, queries: { all: { sql: 'SELECT 1' } } } }),
    'with-address': idea({ title: 'Address', page: PAGE('n', '<p>Write to anna.miller@example.org</p>') }),
    'with-key': idea({ title: 'Key', page: PAGE('n', `<script>const token = "ghp_${'A1b2C3d4'.repeat(5)}";</script>`) }),
    'with-from': idea({ title: 'From', manifest: { version: 1, title: 'From', size: { w: 4, h: 3 }, from: { entry: 'le_aaaaaaaaaaaa', version: 1, by: 'Someone' } } }),
  };
}
const GOOD = ['plant-round', 'rain-today'];
const BAD: Record<string, string> = { 'wrong-hash': 'hash', 'breaks-page': 'page', 'with-queries': 'queries', 'with-address': 'email', 'with-key': 'looks_like_key', 'with-from': 'from' };

function wrongHash(entries: IndexIdea[]): void {
  const entry = entries.find((e) => e.name === 'wrong-hash')!;
  entry.files.find((f) => f.path === 'index.html')!.sha256 = 'f'.repeat(64);
}

interface Setup {
  world: World;
  standIn: GalleryStandIn;
  stranger: GallerySetting;
  product: GallerySetting;
  buildDir: string;
  strangerDir: string;
  productDir: string;
  id: (gallery: GallerySetting, name: string) => string;
}

/**
 * A hub that follows the product's gallery (its build's copy, and a published one at the stand-in)
 * and a stranger's gallery at the stand-in; `fetch` replaces the test's own fetch options.
 */
async function setUp(options: { fetch?: Partial<GalleryFetchOptions>; productUrl?: boolean; build?: Record<string, Record<string, string>> } = {}): Promise<Setup> {
  standIn = await galleryStandIn();
  const root = await tempDir('galleries-');
  const buildDir = path.join(root, 'build');
  const strangerDir = path.join(root, 'stranger');
  const productDir = path.join(root, 'product');
  writeGallery(buildDir, options.build ?? { packing: idea({ title: 'Packing list', version: 1 }) });
  writeGallery(strangerDir, strangerIdeas(), wrongHash);
  writeGallery(productDir, { packing: idea({ title: 'Packing list, version 2', version: 2 }) });
  standIn.serveFolder(strangerDir, '/gallery');
  standIn.serveFolder(productDir, '/product');
  const strangerUrl = standIn.url();
  const stranger: GallerySetting = { id: galleryId(strangerUrl), url: strangerUrl, host: 'gallery.test' };
  const product: GallerySetting = { id: 'product', url: options.productUrl ? standIn.url('gallery.test', '/product') : null, host: null };
  world = await createWorld({
    config: { galleries: [product, stranger] },
    galleryShared: buildDir,
    galleryFetch: { policy: allowOnly('127.0.0.1'), lookup: testLookup({ 'gallery.test': ['127.0.0.1'] }), ca: standIn.ca, ...options.fetch },
  });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  return { world, standIn, stranger, product, buildDir, strangerDir, productDir, id: (g, name) => `gi_${g.id}_${name}` };
}

const galleries = (w: World) => w.hub.context.server!.galleries;
const listed = async (w: World, as = 'bob', lang = 'en'): Promise<LibraryEntry[]> => (await w.api<{ entries: LibraryEntry[] }>('GET', `/api/library?lang=${lang}`, { as })).body.entries.filter((e) => e.gallery);
const admin = (w: World, ...args: string[]): { code: number; out: string; err: string } => {
  const out: string[] = [];
  const err: string[] = [];
  const code = runAdmin(args, w.hub.config, { out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

// --- the settings ------------------------------------------------------------------------------------

describe('which galleries a hub follows', () => {
  it('unset or empty is the product’s own; none is none; others by https address, each with an id of its own', () => {
    expect(parseGalleries(undefined, undefined)).toEqual([{ id: 'product', url: null, host: null }]);
    expect(parseGalleries('', '')).toEqual([{ id: 'product', url: null, host: null }]);
    expect(parseGalleries('none', undefined)).toEqual([]);
    expect(parseGalleries('product', 'https://ideas.example.org/gallery/')).toEqual([{ id: 'product', url: 'https://ideas.example.org/gallery', host: null }]);
    const list = parseGalleries('https://Ideas.Example.org:8443/g/, product', undefined);
    expect(list.map((g) => g.id)).toEqual([galleryId('https://ideas.example.org:8443/g'), 'product']);
    expect(list[0]).toMatchObject({ url: 'https://ideas.example.org:8443/g', host: 'ideas.example.org' });
    expect(list[0]!.id).toMatch(/^g[0-9a-f]{10}$/);
    // The same address, written otherwise, is the same gallery.
    expect(galleryId('https://ideas.example.org:8443/g')).toBe(parseGalleries('https://ideas.example.org:8443/g', undefined)[0]!.id);
  });

  it('refuses at start what is not https, has credentials, a query or a fragment, a gallery twice, and more than eight', () => {
    for (const bad of ['http://ideas.example.org', 'https://u:p@ideas.example.org', 'https://ideas.example.org/?x=1', 'https://ideas.example.org/#x', 'ftp://ideas.example.org', 'ideas.example.org', 'product,product', 'https://a.example.org,https://a.example.org/', 'none,product']) {
      expect(() => parseGalleries(bad, undefined), bad).toThrow();
    }
    expect(() => parseGalleries('product', 'http://ideas.example.org')).toThrow(/PRODUCT_GALLERY_URL/);
    expect(() => parseGalleries('product,https://ideas.example.org/g', 'https://ideas.example.org/g/')).toThrow(/name it as product/);
    const nine = Array.from({ length: 9 }, (_, i) => `https://g${i}.example.org`).join(',');
    expect(() => parseGalleries(nine, undefined)).toThrow(/at most 8/);
    expect(() => loadConfig({ MODE: 'server', GALLERIES: 'http://x.example.org' }, [])).toThrow(/GALLERIES/);
    expect(loadConfig({ MODE: 'server' }, []).galleries).toEqual([{ id: 'product', url: null, host: null }]);
  });
});

// --- listing, searching, previewing and taking ------------------------------------------------------

describe('a gallery served by a stand-in', () => {
  it('lists the ideas that pass, each with its source, and finds them by the same search; no request left but to the gallery', async () => {
    const s = await setUp();
    await galleries(s.world).loadBuild();
    const outcomes = await galleries(s.world).round();
    expect(outcomes).toEqual([expect.objectContaining({ gallery: s.stranger.id, ok: true, listed: 2, failed: 6 })]);
    const shown = await listed(s.world);
    expect(shown.map((e) => e.id)).toEqual([s.id(s.product, 'packing'), ...GOOD.map((n) => s.id(s.stranger, n))]);
    for (const e of shown) expect(e.id).toMatch(GALLERY_IDEA_ID_PATTERN);
    const plant = shown.find((e) => e.widget === 'plant-round')!;
    expect(plant).toMatchObject({ title: 'Plant round', by: { name: 'Ann Gardner' }, gallery: { id: s.stranger.id, host: 'gallery.test' }, starter: false, mine: false, hasScript: false, tags: ['plants'] });
    expect(plant.preview).toMatch(/\/l\/[^/]+\/$/);
    expect(shown.find((e) => e.widget === 'rain-today')).toMatchObject({ hasScript: true, contacts: ['api.open-meteo.com'] });
    expect(shown.find((e) => e.widget === 'packing')).toMatchObject({ gallery: { id: 'product', host: null }, by: { name: '' } });
    // In German, the card's German text.
    expect((await listed(s.world, 'bob', 'de')).find((e) => e.widget === 'plant-round')!.title).toBe('Gießrunde');
    // The same search as the library's (here by words: no embedding service), in either language.
    const found = await s.world.api<{ by: string; entries: LibraryEntry[] }>('GET', '/api/library?q=water%20plants', { as: 'bob' });
    expect(found.body.entries.map((e) => e.id)).toContain(s.id(s.stranger, 'plant-round'));
    const german = await s.world.api<{ entries: LibraryEntry[] }>('GET', '/api/library?q=Gie%C3%9Frunde', { as: 'bob' });
    expect(german.body.entries.map((e) => e.id)).toContain(s.id(s.stranger, 'plant-round'));
    // One idea with its files, as an entry is read before taking it: never idea.json.
    const full = await s.world.api<LibraryEntryFull>('GET', `/api/library/${s.id(s.stranger, 'rain-today')}`, { as: 'bob' });
    expect(full.status).toBe(200);
    expect(full.body.files.map((f) => f.path)).toEqual(['index.html', 'widget.json', 'refresh.mjs']);
    expect(full.body.example).toEqual({ plants: 3 });
    // Its preview is its page in the sandbox, as every preview is.
    const doc = await s.world.hub.widgetApp.request(`${s.world.hub.config.widgetOrigin}${new URL(plant.preview!).pathname}`, { headers: { 'sec-fetch-dest': 'iframe' } });
    expect(doc.status).toBe(200);
    expect(doc.headers.get('content-security-policy')).toContain("connect-src 'none'");
    expect(await doc.text()).toContain('board.onData');
    // The hub asked the gallery only for its index and the files the index names; nothing else, and nobody else.
    for (const request of s.standIn.requests) expect(request.path).toMatch(/^\/gallery\/(index\.json|tiles\/[a-z-]+\/(idea\.json|index\.html|widget\.json|example\.json|refresh\.mjs))$/);
    expect(s.standIn.requests.filter((r) => r.path.startsWith('/product'))).toEqual([]);
  });

  it('leaves out each idea that fails, names it and why to the administrator, and shows it to nobody', async () => {
    const s = await setUp();
    await galleries(s.world).round();
    const shown = await listed(s.world);
    for (const name of Object.keys(BAD)) {
      expect(shown.map((e) => e.widget)).not.toContain(name);
      expect((await s.world.api('GET', `/api/library/${s.id(s.stranger, name)}`, { as: 'bob' })).status, name).toBe(404);
      expect((await s.world.api('POST', `/api/library/${s.id(s.stranger, name)}/take`, { as: 'bob', body: { version: 1 } })).status, name).toBe(404);
    }
    const listedNames = galleries(s.world).store.all().map((i) => i.name);
    const refused = galleries(s.world).store.refusals();
    for (const [name, reason] of Object.entries(BAD)) {
      expect(listedNames, name).not.toContain(name);
      const record = refused.find((i) => i.name === name)!;
      expect(record.problems.map((p) => p.reason), name).toContain(reason);
    }
    const report = admin(s.world, 'galleries');
    expect(report.code).toBe(0);
    expect(report.out).toContain(`${s.stranger.id}  ${s.stranger.url}`);
    expect(report.out).toContain('ideas: 2 listed, 6 failed');
    for (const name of Object.keys(BAD)) expect(report.out).toContain(s.id(s.stranger, name));
    expect(report.out).toMatch(/wrong-hash\/index\.html: This file is not the one the gallery's index names/);
    expect(report.out).toMatch(/breaks-page\/index\.html:\d+: The page opens a connection of its own/);
    expect(report.out).toMatch(/with-address\/index\.html:\d+: An email address is in this line/);
    expect(report.out).toMatch(/with-key\/index\.html:\d+: Something in this line looks like a key or a password/);
    expect(report.out).toMatch(/with-queries\/widget\.json: A tile with queries cannot be offered/);
    expect(report.out).toMatch(/with-from\/widget\.json: widget\.json says where it was taken from/);
    expect(s.world.log.some((l) => l.startsWith(`gallery.idea-failed ${s.stranger.id} wrong-hash hash`))).toBe(true);
    // The administrator's list of the library marks them too.
    expect(admin(s.world, 'library', 'list').out).toContain(`${s.id(s.stranger, 'with-key')}  v1  "Key" (gallery ${s.stranger.id}, fetch)  [FAILED]`);
  });

  it('takes an idea into a workspace through the library’s take: a script only after it was seen, and `from` names the gallery, the idea and its version', async () => {
    const s = await setUp();
    await galleries(s.world).round();
    const runner = await s.world.runner('bob');
    const plant = s.id(s.stranger, 'plant-round');
    const taken = await s.world.api('POST', `/api/library/${plant}/take`, { as: 'bob', body: { version: 1 } });
    expect(taken.status, taken.text).toBe(202);
    const trigger = await waitFor(() => runner.events.map((e) => e.data as Record<string, any>).find((t) => t?.type === 'library-take'));
    expect(trigger).toMatchObject({ entry: plant, version: 1, name: 'plant-round', title: 'Plant round' });
    expect(trigger.files.map((f: { path: string }) => f.path)).toEqual(['index.html', 'widget.json']);
    expect(JSON.parse(trigger.files[1].content).from).toEqual({ entry: plant, version: 1, by: 'Ann Gardner', hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    // The words of its card (idea.json's en and de) go into widget.json, so that its title follows the page's language; the hash is of the files written.
    expect(JSON.parse(trigger.files[1].content)).toMatchObject({
      title: 'Plant round',
      en: { title: 'Plant round', description: 'Each plant with how often it needs water, and today’s round at the top.' },
      de: { title: 'Gießrunde', description: 'Jede Pflanze mit ihrem Rhythmus, und die Runde von heute oben.' },
    });
    expect(JSON.parse(trigger.files[1].content).from.hash).toBe(takenHash(trigger.files));
    expect((await s.world.api('POST', `/api/workspace/triggers/${trigger.id}/result`, { token: 'bob', body: { ok: true, message: '', widget: 'plant-round' } })).status).toBe(200);
    await waitFor(async () => ((await listed(s.world)).find((e) => e.id === plant)!.taken === 1 ? true : undefined));
    // Its example is the gallery's preview only: the copy starts without data.
    expect(await s.world.hub.context.store.get(idFor('bob'), 'plant-round')).toBeNull();
    // An idea with a script: only once the page showed it.
    const rain = s.id(s.stranger, 'rain-today');
    const unseen = await s.world.api('POST', `/api/library/${rain}/take`, { as: 'bob', body: { version: 1 } });
    expect(unseen.status).toBe(409);
    expect(unseen.body.error.code).toBe('script_not_seen');
    // Another version than the one shown: nothing is taken.
    const stale = await s.world.api('POST', `/api/library/${rain}/take`, { as: 'bob', body: { version: 2, script: 'seen' } });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('changed');
    // With "seen", the hash of the files the step showed, which the copy records as its own.
    const shown = (await s.world.api<LibraryEntryFull>('GET', `/api/library/${rain}`, { as: 'bob' })).body;
    const seen = await s.world.api('POST', `/api/library/${rain}/take`, { as: 'bob', body: { version: 1, script: 'seen', hash: shown.hash } });
    expect(seen.status, seen.text).toBe(202);
    const second = await waitFor(() => runner.events.map((e) => e.data as Record<string, any>).find((t) => t?.type === 'library-take' && t.entry === rain));
    expect(second.files.map((f: { path: string }) => f.path)).toEqual(['index.html', 'widget.json', 'refresh.mjs']);
    expect(JSON.parse(second.files[1].content).from).toEqual({ entry: rain, version: 1, by: 'gallery.test', hash: shown.hash });
  });

  it('takes an idea with a script only with the files shown: a script its gallery changed under the same version is shown again, never taken', async () => {
    const s = await setUp();
    await galleries(s.world).round();
    const runner = await s.world.runner('bob');
    const rain = s.id(s.stranger, 'rain-today');
    const shown = (await s.world.api<LibraryEntryFull>('GET', `/api/library/${rain}`, { as: 'bob' })).body;
    expect(shown.files.find((f) => f.path === 'refresh.mjs')!.content).toBe(SCRIPT);
    // The gallery changes the script and keeps the version; the hub fetches it.
    const swapped = "#!/usr/bin/env node\nconsole.log('another script, never shown');\n";
    writeGallery(s.strangerDir, { ...strangerIdeas(), 'rain-today': { ...WITH_SCRIPT, 'refresh.mjs': swapped } }, wrongHash);
    s.standIn.serveFolder(s.strangerDir, '/gallery');
    await galleries(s.world).round();
    expect((await listed(s.world)).find((e) => e.id === rain)!.version).toBe(1);
    // The take of what was shown: the same version and "seen", but not these files.
    const stale = await s.world.api('POST', `/api/library/${rain}/take`, { as: 'bob', body: { version: shown.version, script: 'seen', hash: shown.hash } });
    expect(stale.status, stale.text).toBe(409);
    expect(stale.body.error.code).toBe('changed');
    // It answers with the idea as it is now, to show again.
    expect(stale.body.entry.files.find((f: { path: string }) => f.path === 'refresh.mjs').content).toBe(swapped);
    expect(stale.body.entry.hash).not.toBe(shown.hash);
    // Without the hash of what was shown, an idea with a script is not taken either.
    const unnamed = await s.world.api('POST', `/api/library/${rain}/take`, { as: 'bob', body: { version: shown.version, script: 'seen' } });
    expect(unnamed.status).toBe(409);
    expect(unnamed.body.error.code).toBe('changed');
    expect(runner.events.some((e) => (e.data as { type?: string } | null)?.type === 'library-take')).toBe(false);
    // Shown again and taken: the script that runs is the one shown.
    const again = await s.world.api('POST', `/api/library/${rain}/take`, { as: 'bob', body: { version: stale.body.entry.version, script: 'seen', hash: stale.body.entry.hash } });
    expect(again.status, again.text).toBe(202);
    const trigger = await waitFor(() => runner.events.map((e) => e.data as Record<string, any>).find((t) => t?.type === 'library-take' && t.entry === rain));
    expect(trigger.files.find((f: { path: string }) => f.path === 'refresh.mjs').content).toBe(swapped);
  });

  it('takes an idea into a board on the hub, and none with a script', async () => {
    const s = await setUp();
    await galleries(s.world).round();
    const accounts = s.world.hub.context.server!.accounts;
    accounts.moveWorkspace(idFor('alice'), 'hub');
    await seedHubBoard(s.world.hub.context, idFor('alice'), 'en');
    const plant = s.id(s.stranger, 'plant-round');
    const taken = await s.world.api('POST', `/api/library/${plant}/take`, { as: 'alice', body: { version: 1 } });
    expect(taken.status, taken.text).toBe(202);
    expect(taken.body.outcome).toMatchObject({ ok: true, widget: 'plant-round' });
    const board = await s.world.api('GET', '/api/board', { as: 'alice' });
    expect(JSON.stringify(board.body)).toContain('plant-round');
    const rain = await s.world.api('POST', `/api/library/${s.id(s.stranger, 'rain-today')}/take`, { as: 'alice', body: { version: 1, script: 'seen' } });
    expect(rain.status).toBe(409);
    expect(rain.body.error.code).toBe('needs_workspace');
  });

  it('checks an idea again at the moment of a take: one that fails now is not taken and is gone', async () => {
    const s = await setUp();
    await galleries(s.world).round();
    const plant = s.id(s.stranger, 'plant-round');
    // What the hub kept of it changed under it: the take judges the kept files again, against their index.
    const db = new Database(path.join(s.world.dataDir, 'hub.sqlite'));
    const row = db.prepare("SELECT files FROM gallery_ideas WHERE name = 'plant-round'").get() as { files: string };
    const files = (JSON.parse(row.files) as { path: string; content: string }[]).map((f) => (f.path === 'index.html' ? { ...f, content: f.content.replace('<p id="v">', '<p id="v">fetch(') } : f));
    db.prepare("UPDATE gallery_ideas SET files = ? WHERE name = 'plant-round'").run(JSON.stringify(files));
    db.close();
    await s.world.runner('bob');
    const taken = await s.world.api('POST', `/api/library/${plant}/take`, { as: 'bob', body: { version: 1 } });
    expect(taken.status).toBe(422);
    expect(taken.body.error.code).toBe('entry_refused');
    expect(taken.body.problems.map((p: { reason: string }) => p.reason)).toContain('hash');
    expect((await listed(s.world)).map((e) => e.id)).not.toContain(plant);
  });
});

// --- what fails and what stays ----------------------------------------------------------------------

describe('a gallery that fails changes nothing and stops nothing', () => {
  it('gone, answering with another status, redirecting elsewhere or too large: the hub keeps what it had, and the administrator sees why', async () => {
    const s = await setUp({ fetch: { limits: { requestMs: 2_000 } } });
    await galleries(s.world).round();
    const before = (await listed(s.world)).map((e) => e.id);
    expect(before).toEqual(GOOD.map((n) => s.id(s.stranger, n)));
    const cases: [string, (req: any, res: any) => void, RegExp][] = [
      ['missing', (_req, res) => res.writeHead(404).end(), /^status: /],
      ['redirect', (_req, res) => res.writeHead(301, { location: 'https://127.0.0.1:1/' }).end(), /^redirect: /],
      ['too large', (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(Buffer.alloc(1024 * 1024 + 10, 0x20));
      }, /^too_large: /],
      ['not an index', (_req, res) => res.writeHead(200).end('{"format":2,"ideas":[]}'), /index\.json is not/],
    ];
    for (const [label, answer, why] of cases) {
      s.standIn.answers.set('/gallery/index.json', answer);
      const [outcome] = await galleries(s.world).round();
      expect(outcome!.ok, label).toBe(false);
      expect(outcome!.failure, label).toMatch(why);
      expect((await listed(s.world)).map((e) => e.id), label).toEqual(before);
      const state = galleries(s.world).store.states().find((g) => g.id === s.stranger.id)!;
      expect(state.failure, label).toMatch(why);
      expect(admin(s.world, 'galleries').out, label).toMatch(/failed .*: /);
    }
    // Gone altogether.
    await s.standIn.close();
    const [gone] = await galleries(s.world).round();
    expect(gone!.failure).toMatch(/^connect: /);
    expect((await listed(s.world)).map((e) => e.id)).toEqual(before);
  });

  it('slow: the round ends at its time, and the hub answers others meanwhile', async () => {
    const s = await setUp({ fetch: { limits: { requestMs: 1_500, galleryMs: 3_000 } } });
    s.standIn.answers.set('/gallery/index.json', () => {});
    const round = galleries(s.world).round();
    const started = Date.now();
    const meanwhile = await s.world.api('GET', '/api/library', { as: 'bob' });
    expect(meanwhile.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1_000);
    const [outcome] = await round;
    expect(outcome!.failure).toMatch(/^timeout: /);
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('at a private address: the hub’s own policy refuses it before any connection', async () => {
    const s = await setUp({ fetch: { policy: PUBLIC_ONLY } });
    const [outcome] = await galleries(s.world).round();
    expect(outcome!.failure).toMatch(/^not_public: gallery\.test is not at a public address/);
    expect(s.standIn.requests).toEqual([]);
  });
});

// --- the build's ideas and the higher version ------------------------------------------------------

describe('the build’s own ideas', () => {
  it('are there with no gallery reachable, and a fetched higher version of the same gallery replaces the build’s', async () => {
    const s = await setUp({ productUrl: true, fetch: { policy: allowOnly() } });
    await galleries(s.world).loadBuild();
    // Nothing can be reached (the policy lets no address through): the build's idea is listed all the same.
    const outcomes = await galleries(s.world).round();
    expect(outcomes.every((o) => !o.ok)).toBe(true);
    expect((await listed(s.world)).map((e) => [e.id, e.version, e.title])).toEqual([[s.id(s.product, 'packing'), 1, 'Packing list']]);
    await s.world.close();
    // The same data, now able to reach the product's published gallery, which has version 2.
    world = await createWorld({
      dataDir: s.world.dataDir,
      config: { galleries: [{ ...s.product }, s.stranger] },
      galleryShared: s.buildDir,
      galleryFetch: { policy: allowOnly('127.0.0.1'), lookup: testLookup({ 'gallery.test': ['127.0.0.1'] }), ca: s.standIn.ca },
    });
    world.session('bob');
    await galleries(world).loadBuild();
    await galleries(world).round();
    const shown = (await listed(world)).filter((e) => e.gallery!.id === 'product');
    expect(shown.map((e) => [e.id, e.version, e.title])).toEqual([[s.id(s.product, 'packing'), 2, 'Packing list, version 2']]);
    // Both are kept, listed once.
    expect(galleries(world).store.all().filter((i) => i.gallery === 'product').map((i) => [i.source, i.version])).toEqual([['build', 1], ['fetch', 2]]);
  });

  it('with GALLERIES=none, no idea of any gallery is shown, the build’s included', async () => {
    standIn = await galleryStandIn();
    const dir = await tempDir('galleries-none-');
    writeGallery(dir, { packing: idea({ title: 'Packing list' }) });
    world = await createWorld({ config: { galleries: [] }, galleryShared: dir });
    world.addUser('bob');
    await galleries(world).loadBuild();
    expect(await listed(world)).toEqual([]);
    expect(admin(world, 'galleries').out).toContain('follows no gallery');
  });

  it('the build of this repository carries its copy, and every idea of it is listed', async () => {
    world = await createWorld({});
    world.addUser('bob');
    await galleries(world).loadBuild();
    const names = fs.readdirSync(path.resolve(import.meta.dirname, '../../gallery/shared/tiles'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    expect(names.length).toBeGreaterThanOrEqual(3);
    expect((await listed(world)).map((e) => e.widget)).toEqual(names);
    expect(galleries(world).store.refusals()).toEqual([]);
  });
});

// --- hiding ---------------------------------------------------------------------------------------

describe('an administrator hides', () => {
  it('an idea and a whole gallery, and what is hidden stays hidden across fetches and a new build', async () => {
    const s = await setUp();
    await galleries(s.world).loadBuild();
    await galleries(s.world).round();
    const plant = s.id(s.stranger, 'plant-round');
    expect(admin(s.world, 'library', 'remove', plant).code).toBe(0);
    expect((await listed(s.world)).map((e) => e.id)).not.toContain(plant);
    expect((await s.world.api('GET', `/api/library/${plant}`, { as: 'bob' })).status).toBe(404);
    expect((await s.world.api('POST', `/api/library/${plant}/take`, { as: 'bob', body: { version: 1 } })).status).toBe(404);
    // Its gallery offers a new version of it: still hidden.
    writeGallery(s.strangerDir, { ...strangerIdeas(), 'plant-round': idea({ credit: 'Ann Gardner', version: 2 }) }, wrongHash);
    s.standIn.serveFolder(s.strangerDir, '/gallery');
    await galleries(s.world).round();
    expect((await listed(s.world)).map((e) => e.id)).not.toContain(plant);
    expect(admin(s.world, 'library', 'restore', plant).code).toBe(0);
    expect((await listed(s.world)).find((e) => e.id === plant)!.version).toBe(2);
    // A whole gallery.
    expect(admin(s.world, 'galleries', 'hide', s.stranger.id).code).toBe(0);
    expect((await listed(s.world)).map((e) => e.gallery!.id)).toEqual(['product']);
    await galleries(s.world).round();
    expect((await listed(s.world)).map((e) => e.gallery!.id)).toEqual(['product']);
    expect(admin(s.world, 'galleries').out).toContain(`${s.stranger.id}  ${s.stranger.url}  [HIDDEN]`);
    // The product's own, by its word, across a new build of it.
    expect(admin(s.world, 'library', 'remove', s.id(s.product, 'packing')).code).toBe(0);
    writeGallery(s.buildDir, { packing: idea({ title: 'Packing list', version: 3 }) });
    await galleries(s.world).loadBuild();
    expect(await listed(s.world)).toEqual([]);
    expect(admin(s.world, 'galleries', 'show', s.stranger.id).code).toBe(0);
    expect((await listed(s.world)).map((e) => e.widget)).toEqual(GOOD);
    expect(admin(s.world, 'galleries', 'hide', 'g0000000000').code).not.toBe(0);
  });

  it('an administrator asks for a round, and the hub that fetches does it', async () => {
    const s = await setUp({ fetch: { pollMs: 50, limits: { firstMs: 60_000, everyMs: 60_000 } } });
    const controller = new AbortController();
    galleries(s.world).start(controller.signal);
    try {
      expect(admin(s.world, 'galleries', 'fetch').code).toBe(0);
      await waitFor(() => galleries(s.world).store.states().find((g) => g.id === s.stranger.id)!.answeredAt ?? undefined, 5_000);
      expect((await listed(s.world)).map((e) => e.widget)).toEqual(GOOD);
    } finally {
      controller.abort();
    }
  });
});
