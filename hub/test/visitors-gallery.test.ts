// The gallery for a visitor without an account (visitors-gallery.ts): on a hub with open
// registration, a list of the product's starters and the followed galleries' ideas that is the same
// for everyone and never holds an entry of this server's own gallery, and a preview's document at an
// address that names kind, id, version and language, served from the tiles' origin under a widget
// document's policy and sandbox; every path GET only, without a cookie, limited per client address;
// on a hub with invitations or closed, none of it exists.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { PUBLIC_REQUESTS_PER_MINUTE } from '../src/public-api.ts';
import { widgetCsp, WIDGET_PERMISSIONS_POLICY } from '../src/widget-server.ts';
import { LIBRARY_CONSENT_VERSION, type LibraryEntryFull, type PreparedOffer, type VisitorGalleryResponse } from '../src/shared/types.ts';
import type { HubConfig } from '../src/config.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

let world: World;
afterEach(async () => {
  await world?.close();
});
afterAll(removeTempDirs);

const PAGE = '<!doctype html><html><head><meta charset="utf-8"></head><body><p>Tally preview</p></body></html>\n';
const FILES = [
  { path: 'index.html', content: PAGE },
  { path: 'widget.json', content: JSON.stringify({ version: 1, title: 'Tally', size: { w: 3, h: 2 }, dataVersion: 1 }) },
  { path: 'example.json', content: '{ "count": 3 }' },
];

async function open(config: Partial<HubConfig> = { registration: 'open', workspaceMode: 'byo' }): Promise<World> {
  world = await createWorld({ routineTickMs: 0, config });
  world.addUser('alice');
  world.addUser('bob');
  await world.hub.context.server!.galleries.loadBuild();
  return world;
}

/** Alice offers a tile to the people of this server: an entry of the server's own gallery. */
async function offerTally(): Promise<string> {
  await world.api('PUT', '/api/workspace/offers/tally', { token: 'alice', body: { commit: 'abc1234', files: FILES, hash: 'f'.repeat(64) } });
  const shown = await world.api<PreparedOffer>('GET', '/api/library/prepared/tally', { as: 'alice' });
  const made = await world.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget: 'tally', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
  expect(made.status).toBe(201);
  return made.body.id;
}

/** The tiles' origin's answer, as a frame asks for it. */
async function load(url: string, headers: Record<string, string> = {}): Promise<Response> {
  const { pathname, search } = new URL(url);
  return world.hub.widgetApp.request(`${world.hub.config.widgetOrigin}${pathname}${search}`, { headers: { 'sec-fetch-dest': 'iframe', ...headers } });
}

describe('the list', () => {
  it('holds the starters and the followed gallery\'s ideas, with their examples and previews, and no entry of this server', async () => {
    await open();
    const entry = await offerTally();
    const res = await world.request('GET', '/api/visitors/gallery?lang=en');
    expect(res.status).toBe(200);
    const body = (await res.json()) as VisitorGalleryResponse;
    const ids = body.entries.map((e) => e.id);
    expect(ids).toContain('st_weather');
    expect(ids.some((id) => id.startsWith('gi_product_'))).toBe(true);
    expect(ids).not.toContain(entry);
    expect(ids.every((id) => id.startsWith('st_') || id.startsWith('gi_'))).toBe(true);
    // Nothing of a person: no count, no mark, no owner.
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/"taken"|"mine"|"onBoard"|"proposal"|"offeredAt"|alice|bob|Tally/);
    const weather = body.entries.find((e) => e.id === 'st_weather')!;
    expect(weather.example).not.toBeNull();
    expect(weather.preview).toBe(`${world.hub.config.widgetOrigin}/gallery/s/weather/${weather.version}/`);
    // In German, the starters' own words.
    const german = (await (await world.request('GET', '/api/visitors/gallery?lang=de')).json()) as VisitorGalleryResponse;
    expect(german.entries.find((e) => e.id === 'st_weather')!.title).not.toBe(weather.title);
    // The preview's address names no language: the frame's `locale=` gives it.
    expect(german.entries.find((e) => e.id === 'st_weather')!.preview).toBe(weather.preview);
  });

  it('is the same with a session\'s cookie, sets no cookie, can be kept a minute and answers 304 to its ETag', async () => {
    await open();
    const without = await world.request('GET', '/api/visitors/gallery?lang=en');
    const withCookie = await world.request('GET', '/api/visitors/gallery?lang=en', { as: 'bob' });
    expect(await withCookie.text()).toBe(await without.text());
    for (const res of [without, withCookie]) {
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(res.headers.get('cache-control')).toBe('public, max-age=60');
      expect(res.headers.get('vary')).toBeNull();
    }
    const etag = without.headers.get('etag')!;
    expect(withCookie.headers.get('etag')).toBe(etag);
    const again = await world.request('GET', '/api/visitors/gallery?lang=en', { headers: { 'if-none-match': etag } });
    expect(again.status).toBe(304);
  });

  it('is read with GET only', async () => {
    await open();
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const res = await world.request(method, '/api/visitors/gallery', { body: {} });
      expect(res.status, method).toBe(405);
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    expect((await world.request('HEAD', '/api/visitors/gallery')).status).toBe(200);
  });

  it('counts in the public paths\' table of client addresses and refuses beyond its bound', async () => {
    await open();
    for (let i = 0; i < PUBLIC_REQUESTS_PER_MINUTE; i++) expect((await world.request('GET', '/api/visitors/gallery')).status).toBe(200);
    const refused = await world.request('GET', '/api/visitors/gallery');
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('60');
  });
});

describe('a preview', () => {
  it('is served for a starter and an idea under a widget document\'s policy and sandbox, the same for everyone and kept a day', async () => {
    await open();
    const list = (await (await world.request('GET', '/api/visitors/gallery?lang=en')).json()) as VisitorGalleryResponse;
    const starter = list.entries.find((e) => e.id === 'st_weather')!;
    const idea = list.entries.find((e) => e.id.startsWith('gi_product_'))!;
    for (const entry of [starter, idea]) {
      const res = await load(`${entry.preview}?locale=en-GB`);
      expect(res.status, entry.id).toBe(200);
      expect(res.headers.get('content-security-policy')).toBe(widgetCsp(world.hub.config.publicOrigin, world.hub.config.widgetOrigin));
      expect(res.headers.get('permissions-policy')).toBe(WIDGET_PERMISSIONS_POLICY);
      expect(res.headers.get('cache-control')).toBe('public, max-age=86400, immutable');
      expect(res.headers.get('set-cookie')).toBeNull();
      const html = await res.text();
      expect(html).toContain('data-board-sdk');
      expect(html).not.toMatch(/\balice\b|\bbob\b|br_|bw_|board_session/);
      // The same with a cookie of the hub's, and 304 to its ETag.
      const again = await load(`${entry.preview}?locale=en-GB`, { cookie: 'board_session=whatever', 'if-none-match': res.headers.get('etag')! });
      expect(again.status).toBe(304);
    }
    // Never a page of its own.
    expect((await load(starter.preview, { 'sec-fetch-dest': 'document' })).status).toBe(403);
  });

  it('takes its language from the frame\'s locale alone, as every tile frame does', async () => {
    await open();
    const list = (await (await world.request('GET', '/api/visitors/gallery?lang=en')).json()) as VisitorGalleryResponse;
    const todo = list.entries.find((e) => e.id === 'st_todo')!;
    const german = await load(`${todo.preview}?locale=de`);
    const english = await load(`${todo.preview}?locale=en`);
    const none = await load(todo.preview);
    for (const res of [german, english, none]) expect(res.status).toBe(200);
    const [de, en, plain] = await Promise.all([german.text(), english.text(), none.text()]);
    expect(de).toContain('Aufgaben');
    expect(de).toContain('"lang":"de"');
    expect(en).not.toContain('Aufgaben');
    expect(en).toContain('"lang":"en"');
    // Without a locale: the document as every frame without one gets it, its strings in English and no language for the SDK.
    expect(plain).not.toContain('Aufgaben');
    expect(plain).not.toMatch(/"lang":"(en|de)"/);
    const tags = [german, english, none].map((res) => res.headers.get('etag'));
    expect(new Set(tags).size).toBe(3);
  });

  it('is refused for an entry of this server, an unknown name, a wrong version, a segment more or a query', async () => {
    await open();
    const entry = await offerTally();
    const origin = world.hub.config.widgetOrigin;
    const list = (await (await world.request('GET', '/api/visitors/gallery?lang=en')).json()) as VisitorGalleryResponse;
    const weather = list.entries.find((e) => e.id === 'st_weather')!;
    const refused = [
      `${origin}/gallery/e/${entry}/1/`,
      `${origin}/gallery/s/${entry}/1/`,
      `${origin}/gallery/g/${entry}/1/`,
      `${origin}/gallery/s/tally/1/`,
      `${origin}/gallery/s/no-such-starter/1/`,
      `${origin}/gallery/g/gi_product_no-such-idea/1/`,
      `${origin}/gallery/s/weather/${weather.version + 1}/`,
      `${origin}/gallery/s/weather/0${weather.version}/`,
      `${origin}/gallery/s/weather/${weather.version}/en/`,
      `${origin}/gallery/s/st_weather/${weather.version}/`,
      `${weather.preview}?u=alice`,
    ];
    for (const url of refused) {
      const res = await load(url);
      expect(res.status, url).toBe(404);
      expect(res.headers.get('cache-control'), url).toBe('no-store');
    }
    // A starter an administrator hid is gone for visitors too.
    expect(world.hub.context.server!.library.remove('st_weather')).toBe(true);
    expect((await load(weather.preview)).status).toBe(404);
  });
});

describe('a hub without open registration', () => {
  for (const registration of ['invite', 'closed'] as const) {
    it(`with ${registration}: every path answers as one the hub does not know`, async () => {
      await open({ registration });
      const list = await world.api('GET', '/api/visitors/gallery?lang=en');
      expect(list.status).toBe(404);
      // The hub's own answer for a path it has no route for.
      expect(list.body).toEqual({ error: { code: 'not_found', message: 'no endpoint GET /api/visitors/gallery' } });
      expect((await world.api('POST', '/api/visitors/gallery', { body: {} })).status).toBe(404);
      const version = world.hub.context.server!.library.visibleStarter('st_weather')!.version;
      const preview = await load(`${world.hub.config.widgetOrigin}/gallery/s/weather/${version}/`);
      expect(preview.status).toBe(404);
      expect(await preview.text()).toContain('Widget not found.');
    });
  }
});
