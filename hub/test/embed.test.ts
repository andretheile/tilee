// Finding widgets by meaning, the hub's part: the table of vectors, the preparation of a widget's
// text, the queue that keeps the vectors current, and
// POST /api/widgets/search by meaning and by words, for whom, and only over the asker's own widgets.
// The service is the in-process stand-in of embed-stand-in.ts, which answers as the service's hash
// backend does; the index is driven by tick() instead of its timers.

import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { openHubDb } from '../src/accounts.ts';
import { blobVector, EMBED_DIM, HASH_RULE, MODEL_RULE, RETRY_FIRST_MS, RETRY_MAX_MS, SEARCH_WAIT_MS, type EmbedIndex } from '../src/embed.ts';
import { SEARCHES_PER_MINUTE } from '../src/embed-api.ts';
import { MAX_PARTS, PART_CHARS, PARTS_ALLOWED, PREPARATION_VERSION, prepareWidget } from '../src/embed-text.ts';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import type { PostMessageResponse } from '../src/shared/types.ts';
import { ODD_PAGES } from './embed-pages.ts';
import { standIn, type StandIn } from './embed-stand-in.ts';
import { idFor, removeTempDirs, serverConfig, tempDir, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

const EMBED_URL = 'http://board-embed:8080';

let world: World | null = null;
let service: StandIn;
const extraHubs: Hub[] = [];

afterEach(async () => {
  await world?.close();
  world = null;
  for (const hub of extraHubs.splice(0)) await hub.close();
});
afterAll(removeTempDirs);

/** A board of widgets with words of their own, as a runner uploads it. */
function files(widgets: Record<string, { title: string; description?: string; html?: string }>): Record<string, string> {
  const out: Record<string, string> = {
    'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: [] }),
    'theme.json': JSON.stringify({ version: 1 }),
  };
  for (const [name, w] of Object.entries(widgets)) {
    out[`widgets/${name}/widget.json`] = JSON.stringify({ version: 1, title: w.title, description: w.description, size: { w: 4, h: 3 }, dataVersion: 1 });
    out[`widgets/${name}/index.html`] = w.html ?? `<!doctype html><p>${w.title}</p>`;
  }
  return out;
}

const WEATHER = { title: 'Weather', description: 'Weather forecast: rain, wind and temperature', html: '<!doctype html><p>Weather forecast</p><script>// rain and wind\n</script>' };
const TODO = { title: 'Todo', description: 'Tasks to tick off', html: '<!doctype html><p>Tasks</p><input placeholder="Add a task">' };
const DIARY = { title: 'Insulin', description: 'Blood sugar readings and insulin doses', html: '<!doctype html><p>Glucose diary</p>' };

async function setUp(options: { embed?: boolean; timers?: boolean } = {}): Promise<World> {
  service = standIn();
  world = await createWorld({
    // The account's own widgets alone: a gallery without starters (the library's search has its own tests).
    galleryDir: await tempDir('gallery-none-'),
    config: { embedUrl: options.embed === false ? null : EMBED_URL },
    embedFetch: service.fetch,
    embedTimers: options.timers ?? false,
    triggerTimeoutMs: 60_000,
    routineTickMs: 0,
  });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  return world;
}

const index = (w: World = world!): EmbedIndex => w.hub.context.server!.embed!;
const publish = (handle: string, board: Record<string, string>, w: World = world!) =>
  w.api('PUT', '/api/workspace/snapshot/published', { token: handle, body: { commit: 'abc1234', files: board } });
const search = (q: unknown, init: { as?: string; token?: string; headers?: Record<string, string> } = { as: 'alice' }) =>
  world!.api('POST', '/api/widgets/search', { ...init, body: { q } });
const rows = (w: World, sql: string, ...params: (string | number)[]) => {
  const db = new DatabaseSync(path.join(w.dataDir, 'hub.sqlite'), { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as Record<string, any>[];
  } finally {
    db.close();
  }
};
const vectorsOf = (w: World, user: string) => rows(w, 'SELECT widget, part, text_hash, model, vector FROM widget_vectors WHERE user_id = ? ORDER BY widget, part', idFor(user));

// ---------------------------------------------------------------------------------------------

describe('the table widget_vectors', () => {
  it('has its columns, goes with its account, and is empty in a new hub, whose index has nothing to do', async () => {
    const dataDir = await tempDir('hub-embed-new-');
    const hub = createHub({ ...serverConfig(dataDir), embedUrl: EMBED_URL }, { embedFetch: standIn().fetch, embedTimers: false, routineTickMs: 0 });
    extraHubs.push(hub);
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'), { readOnly: true });
    const columns = db.prepare("SELECT name, type, \"notnull\" AS required, pk FROM pragma_table_info('widget_vectors') ORDER BY cid").all();
    expect(columns).toEqual([
      { name: 'user_id', type: 'TEXT', required: 1, pk: 1 },
      { name: 'widget', type: 'TEXT', required: 1, pk: 2 },
      { name: 'part', type: 'INTEGER', required: 1, pk: 3 },
      { name: 'text_hash', type: 'TEXT', required: 1, pk: 0 },
      { name: 'model', type: 'TEXT', required: 1, pk: 0 },
      { name: 'vector', type: 'BLOB', required: 1, pk: 0 },
      { name: 'embedded_at', type: 'TEXT', required: 1, pk: 0 },
    ]);
    expect(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'widget_vectors'").get()).toMatchObject({ sql: expect.stringMatching(/REFERENCES users \(id\) ON DELETE CASCADE[\s\S]*\) STRICT/) });
    expect(db.prepare('SELECT COUNT(*) AS n FROM widget_vectors').get()).toEqual({ n: 0 });
    db.close();
    await hub.context.server!.embed!.tick();
    expect(hub.context.server!.embed!.pending).toBe(0);
  });

  it('loses an account\'s vectors with the account', async () => {
    const w = await setUp();
    await publish('alice', files({ weather: WEATHER, todo: TODO }));
    await publish('bob', files({ weather: WEATHER }));
    await index().tick();
    expect(vectorsOf(w, 'alice').length).toBeGreaterThan(0);
    const db = openHubDb(w.dataDir);
    db.prepare(`DELETE FROM users WHERE id = '${idFor('alice')}'`).run();
    db.close();
    expect(vectorsOf(w, 'alice')).toEqual([]);
    expect(vectorsOf(w, 'bob').length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------------------------

describe('the prepared text of a widget', () => {
  const page = (body: string, head = '') => `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;

  it('puts the title and the description first, then the words a person sees, then the code', () => {
    const html = page(
      '<h2>Next departures</h2><input placeholder="Search a station" aria-label="Station"><svg><path d="M0 0 L10 10 L20 5"/></svg>' +
        "<script>// Departures from the stop, every minute\nconst empty = 'No trains right now';\nrender();</script>",
      '<style>body { color: var(--board-fg); } .x { margin: 0 }</style>',
    );
    const prepared = prepareWidget('trains', { title: 'Trains', description: 'S-Bahn departures' }, html);
    expect(prepared.title).toBe('Trains');
    expect(prepared.parts).toHaveLength(1);
    const text = prepared.parts[0]!;
    expect(text.indexOf('S-Bahn departures')).toBe(0);
    expect(text).toContain('Next departures');
    expect(text).toContain('Search a station');
    expect(text).toContain('No trains right now');
    expect(text).toContain('// Departures from the stop, every minute');
    expect(text.indexOf('Next departures')).toBeLessThan(text.indexOf('// Departures'));
    // Styles, SVG drawing and the markup say nothing about what the widget is.
    expect(text).not.toContain('--board-fg');
    expect(text).not.toContain('M0 0');
    expect(text).not.toContain('<h2>');
  });

  it('leaves out inline data, encoded strings, data: addresses, a copied library and scripts from a CDN', () => {
    const base64 = 'iVBORw0KGgo'.padEnd(5000, 'A1b2C3d4');
    const minified = '!function(t,e){' + 'var a=t+e;'.repeat(300) + '}(this);';
    const data = Array.from({ length: 60 }, (_, i) => `  { es: 'palabra${i}', de: 'Wort${i}' },`).join('\n');
    const html = page(
      `<img src="data:image/png;base64,${base64}" alt="Holiday photo"><script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>` +
        `<script>/*! dayjs v1.11.13 | MIT */\n${minified}</script>` +
        `<script>// The starter deck\nconst DECK = [\n${data}\n];\nconst photo = "data:image/jpeg;base64,${base64}";\nconst key = "${base64.slice(0, 200)}";\nshow(DECK);</script>`,
    );
    const text = prepareWidget('cards', { title: 'Cards' }, html).parts.join('\n');
    expect(text).toContain('Holiday photo');
    expect(text).toContain('// The starter deck');
    expect(text).toContain("palabra0");
    expect(text).not.toContain('palabra30');
    expect(text).not.toContain(base64.slice(0, 120));
    expect(text).not.toContain('var a=t+e;var a=t+e;');
    expect(text).not.toContain('chart.umd');
    expect(text).toContain('show(DECK);');
  });

  it('splits a long text at line ends into at most 4 parts and cuts the rest (the hub keeps one); the hash follows the text', () => {
    const code = Array.from({ length: 2000 }, (_, i) => `const value${i} = compute(${i}); // step ${i} of the long calculation`).join('\n');
    const html = page(`<script>${code}</script>`);
    const split = prepareWidget('long', { title: 'Long' }, html, { maxParts: PARTS_ALLOWED });
    expect(split.parts).toHaveLength(4);
    for (const part of split.parts) expect(part.length).toBeLessThanOrEqual(PART_CHARS);
    expect(split.parts[1]!.split('\n')[0]).toMatch(/^const value\d+ =/);
    const prepared = prepareWidget('long', { title: 'Long' }, html);
    expect(MAX_PARTS).toBe(1);
    expect(prepared.parts).toEqual([split.parts[0]]);
    expect(prepared.parts[0]).toContain('value0 =');
    expect(prepared.parts.join('\n')).not.toContain('value1999 =');
    // The same text, the same hash; another text, another hash; a change of style changes nothing.
    expect(prepareWidget('long', { title: 'Long' }, html).hash).toBe(prepared.hash);
    expect(prepareWidget('long', { title: 'Longer' }, html).hash).not.toBe(prepared.hash);
    expect(prepareWidget('long', { title: 'Long' }, html.replace('<body>', '<body><style>p{color:red}</style>')).hash).toBe(prepared.hash);
    expect(PREPARATION_VERSION).toMatch(/^p\d+$/);
  });

  it('never throws and stays quick on whatever an agent wrote, up to 1 MB', () => {
    for (const html of ODD_PAGES) {
      const started = performance.now();
      const prepared = prepareWidget('odd', { title: 'Odd', description: 42 }, html);
      expect(performance.now() - started).toBeLessThan(1500);
      expect(prepared.parts.length).toBeGreaterThanOrEqual(1);
      expect(prepared.parts.length).toBeLessThanOrEqual(MAX_PARTS);
      for (const part of prepared.parts) expect(part.length).toBeLessThanOrEqual(PART_CHARS);
    }
    // Without a usable manifest the name is the title; an embed (no index.html) is its manifest.
    expect(prepareWidget('lonely', null, null).title).toBe('lonely');
    expect(prepareWidget('site', { title: 'Site', description: 'Our dashboard' }, null).parts).toEqual(['Our dashboard']);
  });
});

// ---------------------------------------------------------------------------------------------

describe('the queue that keeps the vectors current', () => {
  it('never delays or fails an upload, whatever the service does', async () => {
    const w = await setUp();
    for (const state of ['down', 'slow', 'loading'] as const) {
      service.down = state === 'down';
      service.delayMs = state === 'slow' ? 60_000 : 0;
      service.loading = state === 'loading';
      const started = Date.now();
      const res = await publish('alice', files({ weather: { ...WEATHER, description: `Forecast ${state}` }, todo: TODO }));
      expect(res.status).toBe(200);
      expect(Date.now() - started).toBeLessThan(1000);
    }
    // The upload sent nothing to the service; the queue does, in the background.
    expect(service.requests).toEqual([]);
    expect(vectorsOf(w, 'alice')).toEqual([]);
  });

  it('embeds every widget of the published snapshot, one request at a time, under the model and the preparation', async () => {
    const w = await setUp();
    await publish('alice', files({ weather: WEATHER, todo: TODO }));
    await publish('bob', files({ diary: DIARY }));
    service.delayMs = 20;
    await index().tick();
    expect(service.maxAtOnce).toBe(1);
    // Before any widget: the fixed reference set, as documents.
    expect(service.requests[0]!.task).toBe('document');
    const alice = vectorsOf(w, 'alice');
    expect(alice.map((r) => [r.widget, r.part, r.model])).toEqual([
      ['todo', 0, `hash+${PREPARATION_VERSION}`],
      ['weather', 0, `hash+${PREPARATION_VERSION}`],
    ]);
    for (const row of alice) {
      const vector = blobVector(row.vector as Uint8Array)!;
      expect(vector).toHaveLength(EMBED_DIM);
      expect(Math.abs(Math.hypot(...vector) - 1)).toBeLessThan(1e-5);
      expect(row.text_hash).toMatch(/^[0-9a-f]{64}$/);
    }
    // The service got the model's form for a document with a title.
    expect(service.requests.flatMap((r) => r.texts)).toContain(`title: Weather | text: Weather forecast: rain, wind and temperature\nWeather forecast\n// rain and wind`);
    expect(vectorsOf(w, 'bob').map((r) => r.widget)).toEqual(['diary']);
  });

  it('embeds a widget again when its text changes, and only then; vectors of a widget that left go at once', async () => {
    const w = await setUp();
    await publish('alice', files({ weather: WEATHER, todo: TODO }));
    await index().tick();
    const before = service.requests.length;
    // The same files again, and a change only in the style: nothing to embed.
    await publish('alice', files({ weather: { ...WEATHER, html: WEATHER.html.replace('<p>', '<style>p{color:red}</style><p>') }, todo: TODO }));
    await index().tick();
    expect(service.requests.length).toBe(before);
    // Todo changes: only todo is embedded again.
    await publish('alice', files({ weather: WEATHER, todo: { ...TODO, description: 'Tasks and errands' } }));
    await index().tick();
    expect(service.requests.slice(before).map((r) => r.texts[0]!.slice(0, 13))).toEqual(['title: Todo |']);
    // Weather leaves the snapshot: its vectors are deleted with the upload, also with the service down.
    service.down = true;
    await publish('alice', files({ todo: { ...TODO, description: 'Tasks and errands' } }));
    expect(vectorsOf(w, 'alice').map((r) => r.widget)).toEqual(['todo']);
  });

  it('a text the service refuses is not sent again until it changes, or its widget left the board and came back; another account\'s widget of the same name is not concerned', async () => {
    await setUp();
    service.refuses = 'Tasks';
    const sent = () => service.requests.filter((r) => r.texts[0]!.startsWith('title: Todo')).length;
    const publishAnd = async (handle: string, board: Record<string, { title: string; description?: string; html?: string }>) => {
      const before = sent();
      expect((await publish(handle, files(board))).status).toBe(200);
      await index().tick();
      return sent() - before;
    };
    expect(await publishAnd('alice', { todo: TODO })).toBe(1);
    expect([index().refusedNow(idFor('alice'), 'todo'), index().refusedNow(idFor('bob'), 'todo')]).toEqual([true, false]);
    // Another widget comes and goes: nothing is sent of this one.
    expect(await publishAnd('alice', { todo: TODO, weather: WEATHER })).toBe(0);
    expect(await publishAnd('alice', { todo: TODO })).toBe(0);
    expect(await publishAnd('bob', { todo: TODO })).toBe(1);
    expect(await publishAnd('alice', { todo: { ...TODO, description: 'Tasks and errands' } })).toBe(1);
    // Alice's leaves the board: Bob's stays known.
    expect(await publishAnd('alice', { weather: WEATHER })).toBe(0);
    expect([index().refusedNow(idFor('alice'), 'todo'), index().refusedNow(idFor('bob'), 'todo')]).toEqual([false, true]);
    expect(await publishAnd('alice', { todo: { ...TODO, description: 'Tasks and errands' } })).toBe(1);
    expect(await publishAnd('bob', { todo: TODO })).toBe(0);
  });

  it('tries again when the service does not answer: after 5 seconds, then twice as long, at most every 10 minutes', async () => {
    const w = await setUp();
    service.down = true;
    await publish('alice', files({ weather: WEATHER }));
    for (let i = 0; i < 9; i++) await index().tick();
    const waits = w.log.filter((l) => l.startsWith('embed.retry in')).map((l) => Number(/in (\d+) s/.exec(l)![1]));
    expect(waits).toEqual([5, 10, 20, 40, 80, 160, 320, 600, 600]);
    expect(RETRY_FIRST_MS).toBe(5000);
    expect(RETRY_MAX_MS).toBe(600_000);
    // A 503 while the model loads is waited out the same way.
    service.down = false;
    service.loading = true;
    await index().tick();
    expect(vectorsOf(w, 'alice')).toEqual([]);
    service.loading = false;
    await index().tick();
    expect(vectorsOf(w, 'alice').map((r) => r.widget)).toEqual(['weather']);
  });

  it('at start, embeds every widget that has no vector of the current model and preparation (backfill)', async () => {
    const w = await setUp();
    service.down = true;
    await publish('alice', files({ weather: WEATHER, todo: TODO }));
    await index().tick();
    await w.close();
    world = null;
    // A new hub on the same data, as after a restart, with the service there.
    service = standIn();
    const hub = createHub({ ...serverConfig(w.dataDir), embedUrl: EMBED_URL }, { embedFetch: service.fetch, embedTimers: false, routineTickMs: 0 });
    extraHubs.push(hub);
    await hub.context.server!.embed!.tick();
    expect(vectorsOf(w, 'alice').map((r) => r.widget)).toEqual(['todo', 'weather']);
    // A change of the preparation (another version in `model`) makes everything be embedded again.
    const db = openHubDb(w.dataDir);
    db.prepare("UPDATE widget_vectors SET model = 'hash+p0'").run();
    db.close();
    await hub.close();
    extraHubs.length = 0;
    const again = createHub({ ...serverConfig(w.dataDir), embedUrl: EMBED_URL }, { embedFetch: service.fetch, embedTimers: false, routineTickMs: 0 });
    extraHubs.push(again);
    const sent = service.requests.length;
    await again.context.server!.embed!.tick();
    expect(service.requests.length - sent).toBeGreaterThanOrEqual(2);
    expect(vectorsOf(w, 'alice').map((r) => r.model)).toEqual([`hash+${PREPARATION_VERSION}`, `hash+${PREPARATION_VERSION}`]);
  });

  it('runs by itself: an upload is embedded within moments, also while only its look every 10 minutes waits', async () => {
    const w = await setUp({ timers: true });
    // The first round (the reference set) is over; the next one is 10 minutes away.
    await waitFor(() => (service.requests.length >= 2 ? true : undefined));
    await publish('alice', files({ weather: WEATHER }));
    await waitFor(() => (vectorsOf(w, 'alice').length === 1 ? true : undefined));
    await publish('alice', files({ weather: WEATHER, todo: TODO }));
    await waitFor(() => (vectorsOf(w, 'alice').length === 2 ? true : undefined));
    expect((await search('tasks to tick off')).body).toMatchObject({ by: 'meaning', matches: [{ widget: 'todo' }] });
  });

  it('embeds everything again when the service runs another model', async () => {
    const w = await setUp();
    await publish('alice', files({ weather: WEATHER, todo: TODO }));
    await publish('bob', files({ diary: DIARY }));
    await index().tick();
    service.model = 'other-model@2';
    await index().tick();
    await index().tick();
    expect([...vectorsOf(w, 'alice'), ...vectorsOf(w, 'bob')].map((r) => r.model)).toEqual(Array(3).fill(`other-model@2+${PREPARATION_VERSION}`));
    // Also when the service was away in between and comes back with yet another one.
    service.down = true;
    await index().tick();
    expect((await search('weather forecast with rain and wind')).body.by).toBe('words');
    service.down = false;
    service.model = 'other-model@3';
    await index().tick();
    expect([...vectorsOf(w, 'alice'), ...vectorsOf(w, 'bob')].map((r) => r.model)).toEqual(Array(3).fill(`other-model@3+${PREPARATION_VERSION}`));
  });
});

// ---------------------------------------------------------------------------------------------

describe('POST /api/widgets/search', () => {
  it('answers by meaning: the asker\'s widgets that fit, best first, with their scores', async () => {
    await setUp();
    await publish('alice', files({ weather: WEATHER, todo: TODO }));
    await index().tick();
    const found = await search('weather forecast with rain and wind');
    expect(found.status).toBe(200);
    expect(found.body).toEqual({ by: 'meaning', matches: [{ kind: 'own', widget: 'weather', title: 'Weather', description: WEATHER.description, score: expect.any(Number) }] });
    expect(found.body.matches[0].score).toBeGreaterThanOrEqual(HASH_RULE.floor);
    // A request that fits nothing finds nothing.
    expect((await search('build me something completely different')).body).toEqual({ by: 'meaning', matches: [] });
    // The service got the request as a query, and nothing else of it.
    expect(service.requests.filter((r) => r.task === 'query').map((r) => r.texts)).toEqual([['weather forecast with rain and wind'], ['build me something completely different']]);
  });

  it('answers by words when there is no service, when it is down or loading, and when it is slower than 2.5 seconds', async () => {
    const expected = { by: 'words', matches: [{ kind: 'own', widget: 'weather', title: 'Weather', description: WEATHER.description, score: null }] };
    // No service set up.
    await setUp({ embed: false });
    await publish('alice', files({ weather: WEATHER, todo: TODO }));
    expect((await search('a weather widget')).body).toEqual(expected);
    expect((await search('rain forecast')).body).toEqual(expected);
    expect((await search('rain snow')).body).toEqual({ by: 'words', matches: [] });
    await world!.close();
    // Down, loading, slow.
    await setUp();
    await publish('alice', files({ weather: WEATHER, todo: TODO }));
    await index().tick();
    service.down = true;
    expect((await search('weather')).body).toEqual(expected);
    service.down = false;
    service.loading = true;
    expect((await search('weather')).body).toEqual(expected);
    service.loading = false;
    service.delayMs = SEARCH_WAIT_MS + 1500;
    const started = Date.now();
    expect((await search('weather')).body).toEqual(expected);
    expect(Date.now() - started).toBeGreaterThanOrEqual(SEARCH_WAIT_MS - 50);
    expect(Date.now() - started).toBeLessThan(SEARCH_WAIT_MS + 1000);
    service.delayMs = 0;
    expect((await search('weather forecast with rain and wind')).body.by).toBe('meaning');
  }, 20_000);

  it('answers by words while a widget of the asker has no vector yet, so that none is missed', async () => {
    await setUp();
    await publish('alice', files({ weather: WEATHER }));
    await index().tick();
    expect((await search('weather forecast with rain and wind')).body.by).toBe('meaning');
    await publish('alice', files({ weather: WEATHER, todo: TODO }));
    expect((await search('tasks')).body).toEqual({ by: 'words', matches: [{ kind: 'own', widget: 'todo', title: 'Todo', description: TODO.description, score: null }] });
    await index().tick();
    expect((await search('tasks to tick off')).body).toMatchObject({ by: 'meaning', matches: [{ widget: 'todo' }] });
  });

  it('checks the request: q from 1 to 500 characters', async () => {
    await setUp();
    for (const q of [undefined, '', '   ', 42, 'x'.repeat(501), ['weather']]) {
      const res = await search(q);
      expect(res.status, JSON.stringify(q)).toBe(400);
      expect(res.body.error.code).toBe('invalid_body');
    }
    expect((await world!.api('POST', '/api/widgets/search', { as: 'alice', body: 'not json' })).status).toBe(400);
    expect((await search('x'.repeat(500))).status).toBe(200);
  });

  it(`allows ${SEARCHES_PER_MINUTE} searches a minute per account, and then 429`, async () => {
    await setUp();
    for (let i = 0; i < SEARCHES_PER_MINUTE; i++) expect((await search(`weather ${i}`)).status).toBe(200);
    const refused = await search('weather');
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('rate_limited');
    // Another account has its own.
    expect((await search('weather', { as: 'bob' })).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------------------------

describe('who may search', () => {
  let runner: EventStream;

  async function withRuns(): Promise<void> {
    await setUp();
    expect((await world!.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await world!.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
    await publish('alice', files({ weather: WEATHER, todo: TODO }));
    await world!.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1234', files: files({ weather: WEATHER, todo: TODO }) } });
    await index().tick();
    runner = await world!.runner('alice');
  }

  async function runToken(conversation: 'assistant' | 'builder'): Promise<string> {
    const sent = await world!.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Add a weather widget', conversation } });
    expect(sent.status).toBe(202);
    const trigger = await waitFor(() => runner.events.map((e) => e.data as Record<string, any>).find((t) => t?.type === 'agent-run' && t.run === sent.body.run.id));
    return trigger.runToken as string;
  }

  it('a session, and the run token of a builder run, for the user\'s own widgets', async () => {
    await withRuns();
    expect((await search('weather forecast with rain and wind')).body).toMatchObject({ by: 'meaning', matches: [{ widget: 'weather' }] });
    const builder = await runToken('builder');
    const res = await search('weather forecast with rain and wind', { headers: { authorization: `Bearer ${builder}` } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ by: 'meaning', matches: [{ widget: 'weather' }] });
  });

  it('not the run token of an assistant or routine run, not a workspace token, nobody signed out', async () => {
    await withRuns();
    const assistant = await runToken('assistant');
    const byAssistant = await search('weather', { headers: { authorization: `Bearer ${assistant}` } });
    expect(byAssistant.status).toBe(403);
    expect(byAssistant.body.error.code).toBe('token_not_allowed');
    const byToken = await search('weather', { token: 'alice' });
    expect(byToken.status).toBe(403);
    expect(byToken.body.error.code).toBe('token_not_allowed');
    const nobody = await search('weather', {});
    expect(nobody.status).toBe(401);
    // A token that is not valid is refused as on every signed-in path.
    expect((await search('weather', { headers: { authorization: 'Bearer br_' + 'x'.repeat(43) } })).status).toBe(401);
    // Only POST.
    expect((await world!.api('GET', '/api/widgets/search', { as: 'alice' })).status).toBe(404);
  });

  it('a person acting for a page account finds that account\'s widgets; a visitor of the page finds only their own', async () => {
    await setUp();
    expect((await world!.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'projectx', name: 'Project X' } })).status).toBe(201);
    await publish('projectx', files({ diary: DIARY }));
    await publish('bob', files({ todo: TODO }));
    await index().tick();
    expect((await world!.api('POST', '/api/session/act-as', { as: 'alice', body: { handle: 'projectx' } })).status).toBe(200);
    expect((await search('blood sugar readings and insulin doses')).body).toMatchObject({ by: 'meaning', matches: [{ widget: 'diary' }] });
    expect((await world!.api('DELETE', '/api/session/act-as', { as: 'alice' })).status).toBe(200);
    // Bob visits the page account's page: a search is his own.
    expect((await search('blood sugar readings and insulin doses', { as: 'bob' })).body).toEqual({ by: 'meaning', matches: [] });
    expect((await search('insulin', { as: 'bob' })).body.matches).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------

describe('one account never finds, counts or senses another\'s widgets', () => {
  it('the answer, its scores and its kind are the same whatever other accounts have', async () => {
    const w = await setUp();
    await publish('bob', files({ todo: TODO, weather: { ...WEATHER, title: 'Wetter' } }));
    await index().tick();
    const asks = ['blood sugar readings and insulin doses', 'insulin', 'weather forecast with rain and wind', 'tasks to tick off', 'diary'];
    const alone = [];
    for (const q of asks) alone.push((await search(q, { as: 'bob' })).body);
    // Alice gets widgets that fit Bob's requests exactly, many of them, one not embedded yet.
    const many: Record<string, typeof DIARY> = { diary: DIARY };
    for (let i = 0; i < 40; i++) many[`insulin-${i}`] = { ...DIARY, title: `Insulin ${i}` };
    await publish('alice', files(many));
    await index().tick();
    await publish('alice', files({ ...many, extra: TODO }));
    for (const [i, q] of asks.entries()) expect((await search(q, { as: 'bob' })).body, q).toEqual(alone[i]);
    // And Alice finds her own, not Bob's.
    const hers = await search('weather forecast with rain and wind', { as: 'alice' });
    expect(hers.body.matches.map((m: { widget: string }) => m.widget)).not.toContain('weather');
    expect(JSON.stringify(hers.body)).not.toContain('Wetter');
    // Neither answer carries a vector, a count or anything but the matches.
    for (const body of [hers.body, ...alone]) {
      expect(Object.keys(body).sort()).toEqual(['by', 'matches']);
      for (const m of body.matches) expect(Object.keys(m).sort()).toEqual(['description', 'kind', 'score', 'title', 'widget']);
    }
    // The words fallback reads the asker's widgets only.
    service.down = true;
    expect((await search('insulin', { as: 'bob' })).body).toEqual({ by: 'words', matches: [] });
    expect(vectorsOf(w, 'bob').every((r) => r.widget === 'todo' || r.widget === 'weather')).toBe(true);
  });

  it('nothing of a request or of a widget\'s text is logged', async () => {
    const w = await setUp();
    const secret = 'zebracorn';
    await publish('alice', files({ weather: { ...WEATHER, description: `Forecast ${secret}`, html: `<p>${secret}</p>` } }));
    await index().tick();
    await search(`${secret} weather`);
    service.down = true;
    await publish('alice', files({ weather: { ...WEATHER, description: `Forecast ${secret} two` } }));
    await index().tick();
    await search(`${secret} rain`);
    expect(w.log.join('\n')).not.toContain(secret);
    expect(w.log.join('\n')).not.toContain('rain');
  });

  it('the rule for the model is the one measured', () => {
    expect(MODEL_RULE).toEqual({ floor: 0.7, margin: 0.09 });
  });
});
