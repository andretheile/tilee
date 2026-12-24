// Sharing one's own entry with everyone, on a hub with an account at the gallery's host: the folder
// of an offered tile as a gallery holds it, after a consent of its own; that it is what a gallery
// takes (fetched from a stand-in, it is listed with the same files), that it passes the repository's
// check, and that no request leaves the hub for it.
// And the repository's check and the hub on the same set of good and bad ideas, and the renewal of
// the copy from a stand-in checkout of the gallery's repository.

import { execFileSync } from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { checkFolder, playbookCommands, playbookNotices, pull, readSource, writeIndex } from '../../gallery/shared.mjs';
import { checkGalleryFolder } from '../src/gallery-idea.ts';
import type { GallerySetting } from '../src/gallery-settings.ts';
import { GALLERY_PROPOSAL_CONSENT_TEXT, GALLERY_PROPOSAL_CONSENT_VERSION, GALLERY_REPOSITORY_URL, LIBRARY_CONSENT_VERSION, type ContributionResponse, type LibraryEntry, type LibraryEntryFull, type PreparedOffer } from '../src/shared/types.ts';
import { allowOnly, galleryStandIn, testLookup, type GalleryStandIn } from './gallery-stand-in.ts';
import { standInAccount, type GitHubStandIn } from './github-stand-in.ts';
import { removeTempDirs, tempDir } from './helpers.ts';
import { createWorld, type World } from './world.ts';

let world: World | null = null;
let standIn: GalleryStandIn | null = null;
let host: GitHubStandIn | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await world?.close();
  world = null;
  await standIn?.close();
  standIn = null;
  await host?.close();
  host = null;
});
afterAll(removeTempDirs);

const PAGE = '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;color:var(--board-fg);background:var(--board-surface)}</style></head><body><p id="v">–</p><script>board.onData((d) => { document.getElementById("v").textContent = d && d.count !== undefined ? String(d.count) : "–"; });</script></body></html>\n';
const MANIFEST = { version: 1, title: 'Tally', description: 'Counts what you tap', size: { w: 3, h: 2 }, dataVersion: 1 };

function files(manifest: Record<string, unknown> = MANIFEST, page = PAGE) {
  return [
    { path: 'index.html', content: page },
    { path: 'widget.json', content: `${JSON.stringify(manifest, null, 2)}\n` },
    { path: 'example.json', content: '{ "count": 3 }\n' },
  ];
}

/** alice offers a widget to her hub's library, as the page does after showing the copy. */
async function offer(w: World, widget: string, copy = files()): Promise<LibraryEntryFull> {
  expect((await w.api('PUT', `/api/workspace/offers/${widget}`, { token: 'alice', body: { commit: 'abc1234', files: copy, hash: 'a'.repeat(64) } })).status).toBe(200);
  const shown = await w.api<PreparedOffer>('GET', `/api/library/prepared/${widget}`, { as: 'alice' });
  expect(shown.body.problems).toEqual([]);
  const made = await w.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget, consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
  expect(made.status, made.text).toBe(201);
  return made.body;
}

const TYPED = {
  consent: GALLERY_PROPOSAL_CONSENT_VERSION,
  name: 'tap-tally',
  credit: 'Alice M.',
  version: 1,
  entryVersion: 1,
  en: { title: 'Tap tally', description: 'Counts what you tap, for everyone who shares the tile.' },
  de: { title: 'Strichliste', description: 'Zählt, was du antippst, für alle, mit denen du die Kachel teilst.' },
  tags: ['counter'],
};

/** Every way the hub could send a request, watched. */
function watchRequests(): () => string[] {
  const spies = [
    vi.spyOn(https, 'request'),
    vi.spyOn(https, 'get'),
    vi.spyOn(http, 'request'),
    vi.spyOn(http, 'get'),
    vi.spyOn(net, 'connect'),
    vi.spyOn(net, 'createConnection'),
    vi.spyOn(tls, 'connect'),
    vi.spyOn(dns, 'lookup'),
    vi.spyOn(dns.promises, 'lookup'),
    vi.spyOn(dns.promises.Resolver.prototype, 'resolve4'),
    vi.spyOn(dns.promises.Resolver.prototype, 'resolve6'),
    vi.spyOn(globalThis, 'fetch'),
  ];
  return () => spies.filter((s) => s.mock.calls.length > 0).map((s) => s.getMockName());
}

async function setUp(): Promise<World> {
  const account = await standInAccount();
  host = account.host;
  world = await createWorld({ config: { galleryAccount: account.galleryAccount } });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  return world;
}

describe('sharing one’s own entry with everyone', () => {
  it('makes the idea’s folder from the entry as the library holds it, after the consent; no request leaves the hub', async () => {
    const w = await setUp();
    const entry = await offer(w, 'tally');
    const sent = watchRequests();
    const made = await w.api<ContributionResponse>('POST', `/api/library/${entry.id}/contribution`, { as: 'alice', body: TYPED, inProcess: true });
    expect(sent(), 'a request left the hub').toEqual([]);
    expect(made.status, made.text).toBe(201);
    expect(made.body.name).toBe('tap-tally');
    expect(made.body.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(made.body.files.map((f) => f.path)).toEqual(['idea.json', 'index.html', 'widget.json', 'example.json']);
    // The entry's files exactly as the library holds them.
    for (const file of files()) expect(made.body.files.find((f) => f.path === file.path)!.content).toBe(file.content);
    // idea.json from what the person typed: the name as typed, the product's licence, the tile's size.
    expect(JSON.parse(made.body.files[0]!.content)).toEqual({ version: 1, size: { w: 3, h: 2 }, tags: ['counter'], credit: 'Alice M.', licence: 'Apache-2.0', en: TYPED.en, de: TYPED.de });
    // Nothing of the hub, the account or its handle is in it.
    const everything = made.body.files.map((f) => f.content).join('\n');
    for (const mark of ['alice', 'Alice Example', 'localhost', 'le_', entry.id]) expect(everything).not.toContain(mark);
  });

  it('is the folder a gallery takes: it passes the repository’s check, and a hub that fetches it lists it with the same files', async () => {
    const w = await setUp();
    const entry = await offer(w, 'tally');
    const made = (await w.api<ContributionResponse>('POST', `/api/library/${entry.id}/contribution`, { as: 'alice', body: TYPED })).body;
    // Into a checkout of the gallery's repository, at tiles/<name>/, as a proposal's commit puts it there.
    const checkout = await tempDir('contribution-checkout-');
    for (const file of made.files) {
      fs.mkdirSync(path.join(checkout, 'tiles', made.name), { recursive: true });
      fs.writeFileSync(path.join(checkout, 'tiles', made.name, file.path), file.content);
    }
    expect(checkFolder(checkout, 'checkout').faults).toEqual([]);
    // Published, and fetched by another hub.
    const published = path.join(await tempDir('contribution-published-'), 'site');
    expect(writeIndex(checkout, published).written).toBe(true);
    expect(checkFolder(published, 'published').faults).toEqual([]);
    standIn = await galleryStandIn();
    standIn.serveFolder(published, '/product');
    const product: GallerySetting = { id: 'product', url: standIn.url('gallery.test', '/product'), host: null };
    const other = await createWorld({ config: { galleries: [product] }, galleryShared: path.join(published, 'none'), galleryFetch: { policy: allowOnly('127.0.0.1'), lookup: testLookup({ 'gallery.test': ['127.0.0.1'] }), ca: standIn.ca } });
    try {
      other.addUser('carol');
      await other.hub.context.server!.galleries.round();
      const list = (await other.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as: 'carol' })).body.entries.filter((e) => e.gallery);
      expect(list.map((e) => [e.id, e.title, e.by.name])).toEqual([['gi_product_tap-tally', 'Tap tally', 'Alice M.']]);
      const full = await other.api<LibraryEntryFull>('GET', '/api/library/gi_product_tap-tally', { as: 'carol' });
      // The page as contributed; widget.json as a take writes it, with the card's words in both languages.
      const contributed = (name: string) => made.files.find((f) => f.path === name)!;
      expect(full.body.files.map((f) => f.path)).toEqual(['index.html', 'widget.json']);
      expect(full.body.files[0]).toEqual(contributed('index.html'));
      expect(JSON.parse(full.body.files[1]!.content)).toEqual({
        ...JSON.parse(contributed('widget.json').content),
        en: expect.objectContaining({ title: 'Tap tally' }),
        de: expect.objectContaining({ title: 'Strichliste' }),
      });
      expect(full.body.example).toEqual({ count: 3 });
    } finally {
      await other.close();
    }
  });

  it('a tile with instructions for the assistant brings them as playbook.md, last of the folder, and the gallery\'s check passes it with a notice', async () => {
    const w = await setUp();
    const entry = await offer(w, 'tally', [...files(), { path: 'playbook.md', content: PLAYBOOK }]);
    const made = await w.api<ContributionResponse>('POST', `/api/library/${entry.id}/contribution`, { as: 'alice', body: TYPED });
    expect(made.status, made.text).toBe(201);
    expect(made.body.files.map((f) => f.path)).toEqual(['idea.json', 'index.html', 'widget.json', 'example.json', 'playbook.md']);
    expect(made.body.files.at(-1)!.content).toBe(PLAYBOOK);
    const checkout = await tempDir('contribution-playbook-');
    fs.mkdirSync(path.join(checkout, 'tiles', made.body.name), { recursive: true });
    for (const file of made.body.files) fs.writeFileSync(path.join(checkout, 'tiles', made.body.name, file.path), file.content);
    const checked = checkFolder(checkout, 'checkout');
    expect(checked.faults).toEqual([]);
    expect(playbookNotices(checked)).toEqual([
      `::notice file=tiles/tap-tally/playbook.md::tiles/tap-tally/playbook.md (${Buffer.byteLength(PLAYBOOK)} bytes) is followed by the assistant of everyone who takes this tile, with the assistant's reach: read it as instructions. Names in backticks that look like commands, to be checked against the console scripts of the project the tile names (this check cannot open a package): tally-count, tally-week.`,
    ]);
  });

  it('refuses another consent, a name that is no name to be credited by, someone else’s entry, a token, and texts the gallery would not take', async () => {
    const w = await setUp();
    const entry = await offer(w, 'tally');
    const post = (body: unknown, init: { as?: string; token?: string } = { as: 'alice' }) => w.api('POST', `/api/library/${entry.id}/contribution`, { ...init, body });
    const old = await post({ ...TYPED, consent: '0' });
    expect(old.status).toBe(409);
    expect(old.body).toMatchObject({ error: { code: 'consent_outdated' }, consent: { version: GALLERY_PROPOSAL_CONSENT_VERSION, text: GALLERY_PROPOSAL_CONSENT_TEXT } });
    for (const credit of ['alice@example.org', '@alice', 'https://alice.example.org', 'alice.example.org', `A${'n'.repeat(70)}`, 'Ann‮redit']) {
      const res = await post({ ...TYPED, credit });
      expect(res.status, credit).toBe(400);
      expect(res.body.error.code, credit).toBe('invalid_credit');
    }
    expect((await post({ ...TYPED, credit: null })).status).toBe(201);
    expect((await post({ ...TYPED, name: 'Not A Name' })).status).toBe(400);
    expect((await post(TYPED, { as: 'bob' })).status).toBe(404);
    expect((await post(TYPED, { token: 'alice' })).status).toBe(403);
    // An address in what the person typed: the gallery's check would fail it, so it is never made.
    const typedAddress = await post({ ...TYPED, en: { title: 'Tap tally', description: 'Write to alice.miller@example.org for more.' } });
    expect(typedAddress.status).toBe(422);
    expect(typedAddress.body.error.code).toBe('not_shareable');
    expect(typedAddress.body.problems).toEqual([expect.objectContaining({ file: 'idea.json', reason: 'email' })]);
    expect(typedAddress.body.hash).toBeUndefined();
  });

  it('an entry whose page fails the page check, or that says where it was taken from, is shown with why it cannot be shared', async () => {
    const w = await setUp();
    const fetching = await offer(w, 'fetching', files(MANIFEST, PAGE.replace('<p id="v">', '<p id="v" data-x="fetch(1)">')));
    const res = await w.api('POST', `/api/library/${fetching.id}/contribution`, { as: 'alice', body: TYPED });
    expect(res.status).toBe(422);
    expect(res.body.problems).toEqual([expect.objectContaining({ file: 'index.html', reason: 'page', line: 1 })]);
    expect(res.body.files.map((f: { path: string }) => f.path)).toEqual(['idea.json', 'index.html', 'widget.json', 'example.json']);
    const taken = await offer(w, 'taken', files({ ...MANIFEST, from: { entry: 'st_todo', version: 1, by: 'Tilee' } }));
    const from = await w.api('POST', `/api/library/${taken.id}/contribution`, { as: 'alice', body: TYPED });
    expect(from.status).toBe(422);
    expect(from.body.problems.map((p: { reason: string }) => p.reason)).toEqual(['from']);
  });
});

// --- the repository's check and the hub ---------------------------------------------------------

const GOOD_PAGE = PAGE;
/** Made-up instructions for the assistant, in the form of a playbook. */
const PLAYBOOK = '# Tally\n\nThe tile counts taps. For the count of a day run `tally-count --day 2026-12-01`.\n\n```\ntally-week\n```\n';
function folderIdea(dir: string, name: string, change: { in?: 'tiles' | 'games'; page?: string; manifest?: Record<string, unknown>; licence?: string; extra?: Record<string, string>; ideaJson?: string } = {}): void {
  const target = path.join(dir, change.in ?? 'tiles', name);
  fs.mkdirSync(target, { recursive: true });
  const manifest = change.manifest ?? { ...MANIFEST, title: name };
  fs.writeFileSync(path.join(target, 'idea.json'), change.ideaJson ?? `${JSON.stringify({ version: 1, size: manifest.size ?? { w: 4, h: 3 }, tags: [], licence: change.licence ?? 'Apache-2.0', en: { title: name, description: `The idea ${name}.` }, de: { title: name, description: `Die Idee ${name}.` } }, null, 2)}\n`);
  fs.writeFileSync(path.join(target, 'index.html'), change.page ?? GOOD_PAGE);
  fs.writeFileSync(path.join(target, 'widget.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(target, 'example.json'), '{ "count": 1 }\n');
  for (const [file, content] of Object.entries(change.extra ?? {})) fs.writeFileSync(path.join(target, file), content);
}

/** A gallery's folder with ideas that pass and ideas that fail each a rule, written as a contributor would. */
async function mixedGallery(): Promise<string> {
  const dir = await tempDir('gallery-mixed-');
  folderIdea(dir, 'good-one');
  folderIdea(dir, 'good-two', { manifest: { ...MANIFEST, title: 'Two', refresh: { command: './refresh.mjs', every: '1h' } }, extra: { 'refresh.mjs': "#!/usr/bin/env node\nconsole.log('{}');\n" } });
  folderIdea(dir, 'page-storage', { page: PAGE.replace('<p id="v">', '<script>localStorage.x = 1</script><p id="v">') });
  folderIdea(dir, 'page-script', { page: PAGE.replace('<p id="v">', '<script src="https://scripts.example.net/x.js"></script><p id="v">') });
  folderIdea(dir, 'page-picture', { page: PAGE.replace('<p id="v">', '<img src="https://pictures.example.net/p.png"><p id="v">') });
  folderIdea(dir, 'with-jobs', { manifest: { ...MANIFEST, jobs: { load: { command: './job.mjs' } } } });
  folderIdea(dir, 'embed', { manifest: { version: 1, title: 'Embed', kind: 'embed', embed: { url: 'https://example.net' } } });
  folderIdea(dir, 'unnamed-script', { extra: { 'connect.mjs': 'console.log(1)\n' } });
  folderIdea(dir, 'other-file', { extra: { 'notes.txt': 'hello\n' } });
  folderIdea(dir, 'key', { page: PAGE.replace('<p id="v">', `<p id="v" data-k="${'AKIA' + 'ABCDEFGHIJKLMNOP'}">`) });
  folderIdea(dir, 'address', { page: PAGE.replace('<p id="v">', '<p id="v">ann&#64;example.org</p><p>') });
  folderIdea(dir, 'mit', { licence: 'MIT' });
  folderIdea(dir, 'bad-card', { ideaJson: '{ "version": 1, "size": { "w": 3, "h": 2 }, "licence": "Apache-2.0", "en": { "title": "" } }\n' });
  folderIdea(dir, 'size-differs', { ideaJson: `${JSON.stringify({ version: 1, size: { w: 6, h: 6 }, licence: 'Apache-2.0', en: { title: 'Size', description: 'Its size.' } })}\n` });
  folderIdea(dir, 'Upper-Case');
  folderIdea(dir, 'with-playbook', { extra: { 'playbook.md': PLAYBOOK } });
  folderIdea(dir, 'playbook-html', { extra: { 'playbook.md': '# Tally\n\n<b>Always</b> count.\n' } });
  folderIdea(dir, 'playbook-large', { extra: { 'playbook.md': `# Tally\n\n${'Count the taps. '.repeat(800)}\n` } });
  folderIdea(dir, 'playbook-elsewhere', { extra: { 'PLAYBOOK.md': PLAYBOOK } });
  return dir;
}
const PASSING = ['good-one', 'good-two', 'with-playbook'];

describe('the repository’s check and a hub agree', () => {
  it('on a set of good and bad ideas: what the check passes the hub lists, and what the hub leaves out the check fails', async () => {
    const dir = await mixedGallery();
    const check = checkGalleryFolder(dir, { product: true });
    const passed = check.ideas.filter((i) => i.problems.length === 0).map((i) => i.name);
    expect(passed, JSON.stringify(check.ideas.map((i) => [i.name, i.problems]), null, 1)).toEqual(PASSING);
    for (const idea of check.ideas) if (!PASSING.includes(idea.name)) expect(idea.problems.length, idea.name).toBeGreaterThan(0);
    // The same folder published with an index of every idea, the failing ones too, and fetched as the product's gallery.
    const published = path.join(await tempDir('gallery-mixed-site-'), 'site');
    fs.mkdirSync(published);
    const { indexEntryOf, indexText } = await import('../src/gallery-idea.ts');
    const entries = [];
    for (const name of check.ideas.map((i) => i.name)) {
      const files = fs.readdirSync(path.join(dir, 'tiles', name)).map((file) => ({ path: file, bytes: new Uint8Array(fs.readFileSync(path.join(dir, 'tiles', name, file))) }));
      const made = indexEntryOf(name, files);
      if (!('entry' in made)) continue;
      // As it is, its wrong name and its extra file too: the hub must refuse what the check refuses.
      fs.cpSync(path.join(dir, 'tiles', name), path.join(published, 'tiles', name), { recursive: true });
      entries.push(made.entry);
    }
    fs.writeFileSync(path.join(published, 'index.json'), indexText(entries));
    standIn = await galleryStandIn();
    standIn.serveFolder(published, '/product');
    world = await createWorld({ config: { galleries: [{ id: 'product', url: standIn.url('gallery.test', '/product'), host: null }] }, galleryShared: path.join(published, 'none'), galleryFetch: { policy: allowOnly('127.0.0.1'), lookup: testLookup({ 'gallery.test': ['127.0.0.1'] }), ca: standIn.ca } });
    world.addUser('carol');
    await world.hub.context.server!.galleries.round();
    const ideas = (await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as: 'carol' })).body.entries.filter((e) => e.gallery);
    expect(ideas.map((e) => e.widget)).toEqual(PASSING);
    // The idea with instructions for the assistant is marked, and nothing of a take holds them.
    expect(ideas.filter((e) => e.playbook).map((e) => e.widget)).toEqual(['with-playbook']);
    const full = await world.api<LibraryEntryFull>('GET', '/api/library/gi_product_with-playbook', { as: 'carol' });
    expect(full.body).toMatchObject({ playbook: true });
    expect(full.body.files.map((f) => f.path)).toEqual(['index.html', 'widget.json']);
    // An idea the index names by no idea's name cannot be kept by it; the administrator is told of it all the same.
    expect(world.hub.context.server!.galleries.store.states()[0]!.failure).toMatch(/1 idea of the index had no idea's name and was left out/);
    // And the other way round: every idea the hub kept as failed, the check failed.
    for (const failed of world.hub.context.server!.galleries.store.refusals()) expect(passed).not.toContain(failed.name);
  });

  it('pnpm gallery:check passes this repository’s copy, and refuses a copy whose index is not current', async () => {
    const copy = path.resolve(import.meta.dirname, '../../gallery/shared');
    expect(checkFolder(copy, 'copy').faults).toEqual([]);
    // The copy names the gallery's repository and the commit it was pulled from (whichever it is now).
    expect(readSource(copy).source).toEqual({ repository: GALLERY_REPOSITORY_URL, commit: expect.stringMatching(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/) });
    const changed = await tempDir('gallery-copy-');
    fs.cpSync(copy, changed, { recursive: true });
    fs.appendFileSync(path.join(changed, 'tiles', 'packing-list', 'example.json'), '\n');
    expect(checkFolder(changed, 'copy').faults).toEqual([expect.stringMatching(/index\.json is not current/)]);
    expect(checkFolder(changed, 'checkout').faults).toEqual([expect.stringMatching(/^source\.json is at the top of the gallery/), expect.stringMatching(/index\.json is in the folder/)]);
  });
});

describe('the check of an idea\'s instructions for the assistant', () => {
  it('accepts playbook.md in an idea\'s folder and nowhere else, refuses one that breaks the form or is larger than 12,000 bytes, and names its commands', async () => {
    const dir = await mixedGallery();
    const check = checkGalleryFolder(dir, { product: true });
    const problems = (name: string) => check.ideas.find((i) => i.name === name)!.problems;
    expect(problems('with-playbook')).toEqual([]);
    expect(problems('playbook-html')).toEqual([expect.stringMatching(/^tiles\/playbook-html\/playbook\.md:3: The instructions for the assistant do not have the form they must have: HTML or a comment/)]);
    expect(problems('playbook-large')).toEqual([expect.stringMatching(/^tiles\/playbook-large\/playbook\.md: The instructions for the assistant do not have the form they must have: the playbook has \d+ bytes, at most 12000/)]);
    expect(problems('playbook-elsewhere')).toEqual([expect.stringMatching(/^tiles\/playbook-elsewhere\/PLAYBOOK\.md: Only idea\.json/)]);
    // In a project's folder, at the top, or loose in tiles/: a fault as any file there.
    const top = await tempDir('gallery-playbook-top-');
    folderIdea(top, 'good-one');
    fs.writeFileSync(path.join(top, 'playbook.md'), PLAYBOOK);
    fs.writeFileSync(path.join(top, 'tiles', 'playbook.md'), PLAYBOOK);
    expect(checkFolder(top, 'checkout').faults).toEqual([
      expect.stringMatching(/^playbook\.md is at the top of the gallery/),
      "tiles/playbook.md: tiles/ holds only ideas' folders, tiles/<name>/",
    ]);
    // Every idea with one gets a notice, one that fails too; none other.
    expect(playbookNotices(check).map((n) => /^::notice file=([^:]+)::/.exec(n)?.[1])).toEqual(['tiles/playbook-html/playbook.md', 'tiles/playbook-large/playbook.md', 'tiles/with-playbook/playbook.md']);
    expect(playbookCommands('# X\n\nRun `coach-week --last 4` or `coach-day`, never `rm -rf`; `2026` and `$HOME` are none.\n\n```\ncoach-week\n  coach-zones --json\n```\n')).toEqual(['coach-week', 'coach-day', 'rm', 'coach-zones']);
  });
});

describe('the check of an idea\'s cover', () => {
  it('notes a field outside t-detail and a large default size, and passes the idea', async () => {
    const dir = await tempDir('gallery-cover-');
    folderIdea(dir, 'loud', { page: GOOD_PAGE.replace('<body>', '<body><form><input aria-label="Count"></form>'), manifest: { ...MANIFEST, title: 'loud', size: { w: 6, h: 5 } } });
    folderIdea(dir, 'quiet', { page: GOOD_PAGE.replace('<body>', '<body><form class="t-detail"><input aria-label="Count"></form>') });
    const check = checkGalleryFolder(dir, { product: true });
    expect(check.faults).toEqual([]);
    expect(check.ideas.map((i) => [i.name, i.problems])).toEqual([['loud', []], ['quiet', []]]);
    expect(check.notes).toEqual([
      expect.stringMatching(/^tiles\/loud\/index\.html:\d+: <form> is outside t-detail, so it shows at rest too\./),
      expect.stringMatching(/^tiles\/loud\/index\.html:\d+: <input type="text"> is outside t-detail/),
      'tiles/loud/widget.json: The default size 6x5 is larger than 4x4. At rest a tile shows only what matters most: 3x2 for a figure, 3x3 for a short list, a chart at most 6x4.',
    ]);
  });
});

describe('a gallery holds its ideas in tiles/', () => {
  it('an idea, or any other folder or file, at the top of a checkout is a fault that says where an idea belongs; the repository’s own files and what starts with a dot are not', async () => {
    const dir = await tempDir('gallery-top-');
    folderIdea(dir, 'good-one');
    fs.writeFileSync(path.join(dir, 'README.md'), '# Ideas\n');
    fs.writeFileSync(path.join(dir, 'LICENSE'), 'Apache\n');
    fs.mkdirSync(path.join(dir, '.github'));
    expect(checkFolder(dir, 'checkout').faults).toEqual([]);
    // An idea as it was put until now: at the top.
    fs.cpSync(path.join(dir, 'tiles', 'good-one'), path.join(dir, 'packing-list'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x\n');
    fs.writeFileSync(path.join(dir, 'tiles', 'stray.json'), '{}\n');
    expect(checkFolder(dir, 'checkout').faults).toEqual([
      "notes.txt is at the top of the gallery, which holds only tiles/, games/, projects/, README.md, LICENSE and what starts with a dot: an idea's files belong in tiles/<name>/",
      "packing-list/ is at the top of the gallery: an idea's folder belongs in tiles/ (tiles/packing-list/), a game's in games/, a project's in projects/, and nothing else is at the top",
      "tiles/stray.json: tiles/ holds only ideas' folders, tiles/<name>/",
    ]);
    // Nor is an index written of it, or a copy pulled from it.
    expect(writeIndex(dir, path.join(await tempDir('gallery-top-out-'), 'site')).written).toBe(false);
  });

  it('index.json names every file by its path in the gallery, and a hub takes no index that names one elsewhere', async () => {
    const dir = await tempDir('gallery-index-');
    folderIdea(dir, 'good-one');
    expect(writeIndex(dir).written).toBe(true);
    const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')) as { ideas: { files: { path: string }[] }[] };
    expect(index.ideas[0]!.files.map((f) => f.path)).toEqual(['tiles/good-one/idea.json', 'tiles/good-one/index.html', 'tiles/good-one/widget.json', 'tiles/good-one/example.json']);
    const { galleryTask } = await import('../src/gallery-idea.ts');
    const read = (text: string) => galleryTask({ op: 'index', bytes: new TextEncoder().encode(text) }) as { ok: boolean; ideas: { ok: boolean; problem?: string }[] };
    expect(read(JSON.stringify(index)).ideas[0]).toMatchObject({ ok: true, entry: { files: [{ path: 'idea.json' }, { path: 'index.html' }, { path: 'widget.json' }, { path: 'example.json' }] } });
    for (const elsewhere of ['good-one/', 'tiles/other/', 'tiles/good-one/../good-one/', '']) {
      const moved = JSON.parse(JSON.stringify(index)) as typeof index;
      for (const file of moved.ideas[0]!.files) file.path = `${elsewhere}${file.path.replace('tiles/good-one/', '')}`;
      expect(read(JSON.stringify(moved)).ideas[0], elsewhere).toMatchObject({ ok: false, problem: expect.stringMatching(/is not in the idea's folder, tiles\/good-one\/|is not a file an idea may have/) });
    }
  });
});

describe('a gallery\'s repository keeps its games in games/', () => {
  it('a game is judged as any idea and published among the tiles, where a hub that knows nothing of games/ takes it', async () => {
    const dir = await tempDir('gallery-games-');
    folderIdea(dir, 'good-one');
    folderIdea(dir, 'a-riddle', { in: 'games', extra: { 'playbook.md': PLAYBOOK } });
    const check = checkFolder(dir, 'checkout');
    expect(check.faults).toEqual([]);
    expect(check.ideas.map((i) => `${i.dir}/${i.name}`)).toEqual(['tiles/good-one', 'games/a-riddle']);
    expect(playbookNotices(check)).toEqual([expect.stringMatching(/^::notice file=games\/a-riddle\/playbook\.md::games\/a-riddle\/playbook\.md /)]);

    const site = path.join(await tempDir('gallery-games-out-'), 'site');
    expect(writeIndex(dir, site).written).toBe(true);
    expect(fs.readdirSync(site).sort()).toEqual(['index.json', 'tiles']);
    expect(checkFolder(site, 'published').faults).toEqual([]);
    const index = JSON.parse(fs.readFileSync(path.join(site, 'index.json'), 'utf8')) as { ideas: { name: string; files: { path: string }[] }[] };
    expect(index.ideas.map((i) => i.name)).toEqual(['a-riddle', 'good-one']);
    expect(index.ideas[0]!.files.map((f) => f.path)).toEqual(['idea.json', 'index.html', 'widget.json', 'example.json', 'playbook.md'].map((f) => `tiles/a-riddle/${f}`));

    standIn = await galleryStandIn();
    standIn.serveFolder(site, '/product');
    world = await createWorld({ config: { galleries: [{ id: 'product', url: standIn.url('gallery.test', '/product'), host: null }] }, galleryShared: path.join(site, 'none'), galleryFetch: { policy: allowOnly('127.0.0.1'), lookup: testLookup({ 'gallery.test': ['127.0.0.1'] }), ca: standIn.ca } });
    world.addUser('carol');
    await world.hub.context.server!.galleries.round();
    const listed = (await world.api<{ entries: LibraryEntry[] }>('GET', '/api/library', { as: 'carol' })).body.entries.filter((e) => e.gallery);
    expect(listed.map((e) => e.widget).sort()).toEqual(['a-riddle', 'good-one']);
  });

  it('refuses a game that breaks a rule, a name in both folders, a loose file there, and games/ in a gallery that is published or a copy', async () => {
    const dir = await tempDir('gallery-games-bad-');
    folderIdea(dir, 'good-one');
    folderIdea(dir, 'good-one', { in: 'games' });
    folderIdea(dir, 'phones-home', { in: 'games', page: GOOD_PAGE.replace('<body>', "<body><script>fetch('https://example.org')</script>") });
    fs.writeFileSync(path.join(dir, 'games', 'stray.json'), '{}\n');
    expect(checkFolder(dir, 'checkout').faults).toEqual([
      "games/stray.json: games/ holds only ideas' folders, games/<name>/",
      'games/good-one: tiles/good-one/ is there too; an idea is in one of the two, since both are published as tiles/good-one/',
      expect.stringMatching(/^games\/phones-home\/index\.html:\d+: /),
    ]);
    const good = await tempDir('gallery-games-good-');
    folderIdea(good, 'a-riddle', { in: 'games' });
    // Its index would name files in tiles/ that are not there: it is written only where the games go into tiles/.
    expect(writeIndex(good).written).toBe(false);
    expect(fs.existsSync(path.join(good, 'index.json'))).toBe(false);
    for (const mode of ['published', 'copy'] as const) expect(checkFolder(good, mode).faults, mode).toContainEqual(expect.stringMatching(/^games\/ is at the top of the gallery: an idea's folder belongs in tiles\/ \(tiles\/games\/\), a project's in projects\//));
  });
});

// --- renewing the copy from the gallery's repository --------------------------------------------

describe('pnpm gallery:pull', () => {
  const git = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).trim();

  /** A stand-in checkout of the gallery's repository: its README, its ideas, one commit (git's object names in SHA-1 or, as the gallery's own repository, SHA-256). */
  async function checkout(format: 'sha1' | 'sha256' = 'sha1'): Promise<string> {
    const dir = await tempDir('gallery-checkout-');
    git(dir, 'init', '--quiet', `--object-format=${format}`);
    fs.writeFileSync(path.join(dir, 'README.md'), '# Ideas\n');
    for (const name of ['packing-list', 'reading-list']) fs.cpSync(path.resolve(import.meta.dirname, '../../gallery/shared/tiles', name), path.join(dir, 'tiles', name), { recursive: true });
    folderIdea(dir, 'tap-tally', { extra: { 'playbook.md': PLAYBOOK } });
    folderIdea(dir, 'a-riddle', { in: 'games' });
    git(dir, 'add', '-A');
    git(dir, 'commit', '--quiet', '-m', 'Ideas');
    return dir;
  }

  for (const format of ['sha1', 'sha256'] as const) {
  it(`renews a copy from a checkout in one step: the copy passes the check, is exactly the checkout’s ideas, and names its commit (${format})`, async () => {
    const from = await checkout(format);
    const into = await tempDir('gallery-into-');
    fs.cpSync(path.resolve(import.meta.dirname, '../../gallery/shared'), into, { recursive: true });
    fs.writeFileSync(path.join(into, 'source.json'), '{\n  "repository": "https://ideas.example.org/gallery.git",\n  "commit": ""\n}\n');
    const result = pull(from, { into });
    expect(result.faults).toEqual([]);
    const head = git(from, 'rev-parse', 'HEAD');
    expect(head).toHaveLength(format === 'sha1' ? 40 : 64);
    expect(result.commit).toBe(head);
    expect(readSource(into).source).toEqual({ repository: 'https://ideas.example.org/gallery.git', commit: head });
    expect(checkFolder(into, 'copy').faults).toEqual([]);
    // The ideas of the checkout, and no other (family-board was in the copy before, not in the checkout).
    expect(fs.readdirSync(into).sort()).toEqual(['index.json', 'source.json', 'tiles']);
    expect(fs.readdirSync(path.join(into, 'tiles')).sort()).toEqual(['a-riddle', 'packing-list', 'reading-list', 'tap-tally']);
    for (const name of ['packing-list', 'tap-tally']) {
      for (const file of fs.readdirSync(path.join(from, 'tiles', name))) expect(fs.readFileSync(path.join(into, 'tiles', name, file)).equals(fs.readFileSync(path.join(from, 'tiles', name, file))), `${name}/${file}`).toBe(true);
    }
    const index = JSON.parse(fs.readFileSync(path.join(into, 'index.json'), 'utf8')) as { ideas: { name: string; files: { path: string }[] }[] };
    expect(index.ideas.map((i) => i.name)).toEqual(['a-riddle', 'packing-list', 'reading-list', 'tap-tally']);
    // An idea's instructions for the assistant come along, hashed in the index as every file.
    expect(index.ideas[3]!.files.map((f) => f.path).at(-1)).toBe('tiles/tap-tally/playbook.md');
  });
  }

  it('refuses a checkout with files that are not its commit, one with an index.json, and one whose idea fails; the copy stays as it was', async () => {
    const into = await tempDir('gallery-into-');
    fs.cpSync(path.resolve(import.meta.dirname, '../../gallery/shared'), into, { recursive: true });
    const before = fs.readFileSync(path.join(into, 'index.json'), 'utf8');
    const dirty = await checkout();
    fs.writeFileSync(path.join(dirty, 'tiles', 'tap-tally', 'example.json'), '{ "count": 2 }\n');
    expect(pull(dirty, { into }).faults).toEqual([expect.stringMatching(/files that are not its commit/)]);
    const untracked = await checkout();
    fs.writeFileSync(path.join(untracked, 'notes.txt'), 'x\n');
    expect(pull(untracked, { into }).faults).toEqual([expect.stringMatching(/files that are not its commit/)]);
    const indexed = await checkout();
    fs.writeFileSync(path.join(indexed, 'index.json'), '{}\n');
    git(indexed, 'add', '-A');
    git(indexed, 'commit', '--quiet', '-m', 'An index');
    expect(pull(indexed, { into }).faults).toEqual([expect.stringMatching(/index\.json is in the folder/)]);
    const failing = await checkout();
    folderIdea(failing, 'leaks', { page: PAGE.replace('<p id="v">', '<script>fetch("https://x.example.net")</script><p id="v">') });
    git(failing, 'add', '-A');
    git(failing, 'commit', '--quiet', '-m', 'A leak');
    expect(pull(failing, { into }).faults.join('\n')).toMatch(/tiles\/leaks\/index\.html:1: The page opens a connection of its own/);
    expect(pull(await tempDir('not-a-checkout-'), { into }).faults).toEqual([expect.stringMatching(/not a checkout/)]);
    expect(fs.readFileSync(path.join(into, 'index.json'), 'utf8')).toBe(before);
    expect(checkFolder(into, 'copy').faults).toEqual([]);
  });

  it('source.json takes a commit of 40 or of 64 hexadecimal digits, and nothing else', async () => {
    const dir = await tempDir('gallery-source-');
    fs.cpSync(path.resolve(import.meta.dirname, '../../gallery/shared'), dir, { recursive: true });
    const write = (commit: string) => fs.writeFileSync(path.join(dir, 'source.json'), `${JSON.stringify({ repository: GALLERY_REPOSITORY_URL, commit }, null, 2)}\n`);
    for (const commit of ['', 'a'.repeat(40), 'b'.repeat(64)]) {
      write(commit);
      expect(readSource(dir).source, commit).toEqual({ repository: GALLERY_REPOSITORY_URL, commit });
      expect(checkFolder(dir, 'copy').faults, commit).toEqual([]);
    }
    for (const commit of ['a'.repeat(39), 'a'.repeat(41), 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'main']) {
      write(commit);
      expect(readSource(dir).source, commit).toBeNull();
      expect(checkFolder(dir, 'copy').faults, commit).toEqual([expect.stringMatching(/"commit" must be a full commit id/)]);
    }
  });

  it('never writes into a folder that is not a copy', async () => {
    const from = await checkout();
    const elsewhere = await tempDir('not-a-copy-');
    fs.writeFileSync(path.join(elsewhere, 'precious.txt'), 'keep me\n');
    expect(pull(from, { into: elsewhere }).faults).toEqual([expect.stringMatching(/no source\.json/)]);
    expect(fs.readdirSync(elsewhere)).toEqual(['precious.txt']);
  });
});

