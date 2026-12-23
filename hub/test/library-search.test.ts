// The searches with the library: the builder's
// `POST /api/widgets/search` finds the asker's own widgets and the entries and starters together, at
// most 3, an own widget before an entry of the same score, and leaves out an entry a matched widget
// was taken from; the gallery's `GET /api/library?q=` finds entries and starters only, at most 24.
// Both by meaning when the service answers (the in-process stand-in of embed-stand-in.ts) and by
// words otherwise; while an entry has no vector of the current model, by words. Entries' vectors are
// kept apart, compared for every asker, and deleted when an entry is withdrawn, removed or hidden.
// And with entries beside them: a widget of another account that was not offered is never returned,
// counted or hinted at.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { SEARCHES_PER_MINUTE } from '../src/embed-api.ts';
import { judgeCopy } from '../src/library-check.ts';
import type { EmbedIndex } from '../src/embed.ts';
import { LIBRARY_CONSENT_VERSION, type LibraryEntry, type SearchResponse } from '../src/shared/types.ts';
import { standIn, type StandIn } from './embed-stand-in.ts';
import { idFor, removeTempDirs, tempDir } from './helpers.ts';
import { createWorld, type World } from './world.ts';

const EMBED_URL = 'http://board-embed:8080';
let world: World | null = null;
let service: StandIn;

afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

/** A gallery of two starters, so that the tests know exactly what is there. */
async function smallGallery(): Promise<string> {
  const dir = await tempDir('gallery-two-');
  const from = path.resolve(import.meta.dirname, '..', '..', 'gallery', 'starters');
  for (const name of ['weather', 'shopping']) fs.cpSync(path.join(from, name), path.join(dir, name), { recursive: true });
  return dir;
}

async function setUp(options: { embed?: boolean; gallery?: string } = {}): Promise<World> {
  service = standIn();
  world = await createWorld({
    config: { embedUrl: options.embed ? EMBED_URL : null },
    embedFetch: service.fetch,
    embedTimers: false,
    triggerTimeoutMs: 60_000,
    routineTickMs: 0,
    galleryDir: options.gallery ?? (await smallGallery()),
  });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  return world;
}

const index = (): EmbedIndex => world!.hub.context.server!.embed!;

function board(widgets: Record<string, { title: string; description?: string; from?: unknown }>): Record<string, string> {
  const out: Record<string, string> = { 'board.json': '{"version":1,"title":"Board","pinned":[]}', 'theme.json': '{"version":1}' };
  for (const [name, w] of Object.entries(widgets)) {
    out[`widgets/${name}/widget.json`] = JSON.stringify({ version: 1, title: w.title, description: w.description, size: { w: 4, h: 3 }, dataVersion: 1, ...(w.from ? { from: w.from } : {}) });
    out[`widgets/${name}/index.html`] = `<!doctype html><p>${w.title}</p>`;
  }
  return out;
}
const publish = (handle: string, widgets: Record<string, { title: string; description?: string; from?: unknown }>) =>
  world!.api('PUT', '/api/workspace/snapshot/published', { token: handle, body: { commit: 'abc1234', files: board(widgets) } });
const search = (q: string, as = 'alice') => world!.api<SearchResponse>('POST', '/api/widgets/search', { as, body: { q } });
const gallery = (q: string, as = 'alice') => world!.api<{ by: string; entries: LibraryEntry[] }>('GET', `/api/library?q=${encodeURIComponent(q)}`, { as });

async function offer(handle: string, widget: string, title: string, description: string): Promise<string> {
  const files = [
    { path: 'index.html', content: `<!doctype html><p>${title}</p><p>${description}</p>` },
    { path: 'widget.json', content: JSON.stringify({ version: 1, title, description, size: { w: 4, h: 3 }, dataVersion: 1 }) },
    { path: 'example.json', content: '{}' },
  ];
  expect((await world!.api('PUT', `/api/workspace/offers/${widget}`, { token: handle, body: { commit: 'abc1234', files, hash: 'e'.repeat(64) } })).status).toBe(200);
  const shown = (await world!.api('GET', `/api/library/prepared/${widget}`, { as: handle })).body.shown as string;
  const made = await world!.api('POST', '/api/library', { as: handle, body: { widget, consent: LIBRARY_CONSENT_VERSION, shown } });
  expect(made.status).toBe(201);
  return made.body.id as string;
}

const kinds = (res: SearchResponse) => res.matches.map((m) => (m.kind === 'own' ? `own:${m.widget}` : `entry:${m.entry.id}`));

describe('by words (no service)', () => {
  it('finds own widgets and entries together, an own widget before an entry of the same score, at most 3', async () => {
    await setUp();
    await publish('alice', { forecast: { title: 'Weather', description: 'Rain and wind' } });
    const res = (await search('weather')).body;
    expect(res.by).toBe('words');
    expect(kinds(res)).toEqual(['own:forecast', 'entry:st_weather']);
    const entry = res.matches[1]!;
    expect(entry).toMatchObject({ kind: 'entry', score: null, entry: { id: 'st_weather', starter: true, title: 'Weather', hasScript: true, contacts: ['api.open-meteo.com'] } });
    // A starter is found by the words of either language.
    expect(kinds((await search('Wetter')).body)).toEqual(['entry:st_weather']);
    // At most 3 in all.
    await publish('alice', { a: { title: 'List one' }, b: { title: 'List two' }, c: { title: 'List three' } });
    expect((await search('list')).body.matches).toHaveLength(3);
  });

  it('leaves out an entry when a widget the asker took from it is among the matches', async () => {
    await setUp();
    await publish('alice', { weather: { title: 'Weather', from: { entry: 'st_weather', version: 1, by: 'Tilee' } } });
    expect(kinds((await search('weather')).body)).toEqual(['own:weather']);
    // The gallery's own search still lists it: there it is not about building.
    expect((await gallery('weather')).body.entries.map((e) => e.id)).toEqual(['st_weather']);
  });

  it('the gallery\'s search: entries and starters only, by title, description or tag, at most 24', async () => {
    await setUp({ gallery: path.resolve(import.meta.dirname, '..', '..', 'gallery', 'starters') });
    await publish('alice', { list: { title: 'My shopping list' } });
    const id = await offer('bob', 'tally', 'Shopping tally', 'Counts what is in the basket');
    const res = (await gallery('shopping')).body;
    expect(res.by).toBe('words');
    const ids = res.entries.map((e) => e.id);
    expect(ids).toContain('st_shopping');
    expect(ids).toContain(id);
    // Entries and starters only: alice's own widget is not among them.
    expect(res.entries.every((e) => e.id.startsWith('st_') || e.id.startsWith('le_'))).toBe(true);
    expect(res.entries.find((e) => e.id === id)).toMatchObject({ by: { name: 'Bob Example' }, mine: false, score: null });
    // Tags count: "groceries" is a tag of the shopping list.
    const tags = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'gallery', 'starters', 'shopping', 'starter.json'), 'utf8')).tags as string[];
    expect((await gallery(tags[tags.length - 1]!)).body.entries.map((e) => e.id)).toContain('st_shopping');
    expect((await gallery('')).status).toBe(400);
    expect((await gallery('x'.repeat(501))).status).toBe(400);
    // 30 entries straight into the store: through the paths, the limits on judging and offering would wait an hour.
    const library = world!.hub.context.server!.library;
    for (let i = 0; i < 30; i++) {
      const title = `Copy ${i} of a habit tracker`;
      const copy = judgeCopy(
        [
          { path: 'index.html', content: `<!doctype html><p>${title}</p>` },
          { path: 'widget.json', content: JSON.stringify({ version: 1, title, description: 'Habits', size: { w: 4, h: 3 }, dataVersion: 1 }) },
          { path: 'example.json', content: '{}' },
        ],
        [],
        null,
        `copy${i}`,
      );
      expect(copy.problems).toEqual([]);
      library.offer(idFor('bob'), `copy${i}`, copy, LIBRARY_CONSENT_VERSION, idFor('bob'));
    }
    expect((await gallery('habit')).body.entries).toHaveLength(24);
  }, 30_000);

  it('the limit of 30 searches a minute counts both paths together', async () => {
    await setUp();
    for (let i = 0; i < SEARCHES_PER_MINUTE / 2; i++) {
      expect((await search('weather')).status).toBe(200);
      expect((await gallery('weather')).status).toBe(200);
    }
    expect((await search('weather')).status).toBe(429);
    expect((await gallery('weather')).status).toBe(429);
    // Another account has its own.
    expect((await gallery('weather', 'bob')).status).toBe(200);
  });
});

describe('by meaning', () => {
  const rows = (sql: string) => {
    const db = new DatabaseSync(path.join(world!.dataDir, 'hub.sqlite'), { readOnly: true });
    try {
      return db.prepare(sql).all() as Record<string, any>[];
    } finally {
      db.close();
    }
  };

  it('entries have one vector, starters one per language; compared for every asker; gone with the entry', async () => {
    await setUp({ embed: true });
    const id = await offer('bob', 'plants', 'Plant watering', 'When which plant needs water next');
    await index().tick();
    expect(rows('SELECT entry_id, lang FROM library_vectors ORDER BY entry_id, lang')).toEqual([
      { entry_id: id, lang: '' },
      { entry_id: 'st_shopping', lang: 'de' },
      { entry_id: 'st_shopping', lang: 'en' },
      { entry_id: 'st_weather', lang: 'de' },
      { entry_id: 'st_weather', lang: 'en' },
    ]);
    const found = (await search('plant watering when which plant needs water next')).body;
    expect(found).toMatchObject({ by: 'meaning', matches: [{ kind: 'entry', entry: { id }, score: expect.any(Number) }] });
    expect((await gallery('plant watering when which plant needs water next')).body).toMatchObject({ by: 'meaning', entries: [{ id, score: expect.any(Number) }] });
    // Withdrawn: gone from the answer at once, and its vector with it.
    expect((await world!.api('DELETE', `/api/library/${id}`, { as: 'bob' })).status).toBe(200);
    expect(rows(`SELECT entry_id FROM library_vectors WHERE entry_id = '${id}'`)).toEqual([]);
    expect((await search('plant watering when which plant needs water next')).body.matches).toEqual([]);
    // Hidden by an administrator: its vectors go too.
    expect(runAdmin(['library', 'remove', 'st_weather'], world!.hub.config, { out: () => {}, err: () => {} })).toBe(0);
    expect(rows("SELECT entry_id FROM library_vectors WHERE entry_id = 'st_weather'")).toEqual([]);
    await index().tick();
    expect(rows("SELECT entry_id FROM library_vectors WHERE entry_id = 'st_weather'")).toEqual([]);
  });

  it('while an entry has no vector of the current model, a search is answered by words', async () => {
    await setUp({ embed: true });
    await index().tick();
    expect((await search('shopping list of things to buy')).body.by).toBe('meaning');
    const id = await offer('bob', 'plants', 'Plant watering', 'When which plant needs water next');
    const now = (await search('plant watering')).body;
    expect(now.by).toBe('words');
    expect(kinds(now)).toEqual([`entry:${id}`]);
    await index().tick();
    expect((await search('plant watering when which plant needs water next')).body.by).toBe('meaning');
    // A new version is embedded again.
    expect(rows(`SELECT COUNT(*) AS n FROM library_vectors WHERE entry_id = '${id}'`)).toEqual([{ n: 1 }]);
  });
});

describe('another account\'s widgets that were not offered, with entries beside them', () => {
  it('are never returned, counted or hinted at, by meaning or by words; what they offered is', async () => {
    const answers: string[] = [];
    for (const bobHasIt of [false, true]) {
      await setUp({ embed: true });
      await publish('alice', { todo: { title: 'Todo', description: 'Tasks to tick off' } });
      if (bobHasIt) await publish('bob', { insulin: { title: 'Insulin', description: 'Blood sugar readings and insulin doses' }, todo2: { title: 'Todo list', description: 'Tasks to tick off' } });
      await index().tick();
      for (const q of ['blood sugar readings and insulin doses', 'insulin', 'tasks to tick off', 'todo']) {
        const meaning = (await search(q)).body;
        const words = (await gallery(q)).body;
        // A preview's address is sealed anew for every answer; everything else must be the same.
        answers.push(JSON.stringify([meaning, words], (key, value) => (key === 'preview' ? undefined : value)));
        expect(JSON.stringify(meaning)).not.toMatch(/insulin|todo2|Bob/i);
        expect(JSON.stringify(words)).not.toMatch(/insulin|todo2|Bob/i);
      }
      await world!.close();
      world = null;
    }
    // The same answers, word for word, whether bob has those widgets or not.
    expect(answers.slice(0, 4)).toEqual(answers.slice(4));
    // What bob offered is found by alice, under his name.
    await setUp({ embed: true });
    await publish('bob', { insulin: { title: 'Insulin', description: 'Blood sugar readings and insulin doses' } });
    const id = await offer('bob', 'insulin', 'Insulin', 'Blood sugar readings and insulin doses');
    await index().tick();
    expect((await search('blood sugar readings and insulin doses')).body).toMatchObject({ by: 'meaning', matches: [{ kind: 'entry', entry: { id, by: { name: 'Bob Example' }, mine: false } }] });
  });
});
