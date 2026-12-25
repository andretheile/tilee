// The gallery for somebody without an account, on a server that anybody may join: the starters and the ideas
// of the product, the same for everybody and nothing of the people here, and their previews at addresses that
// anybody may keep. On every other server there is no such thing.

import { afterEach, describe, expect, it } from 'vitest';
import { Library } from '../support/library.ts';
import { createMailWorld } from '../support/mail-world.ts';
import type { VisitorGalleryResponse } from '../support/types.ts';
import { closeWorlds, type World } from '../support/world.ts';

const LIST = '/api/visitors/gallery';
const REQUESTS_PER_MINUTE = 120;

let world: World;
afterEach(closeWorlds);

/** A server that anybody may join; it knows the galleries that come with it. */
async function open(registration = 'open'): Promise<World> {
  world = await createMailWorld({ env: { REGISTRATION: registration, WORKSPACE_MODE: 'byo' }, at: '2026-12-10T10:00:00.000Z' });
  await world.addUsers('alice', 'bob');
  await world.round('galleries');
  return world;
}

const listed = async (language = 'en') => (await world.api<VisitorGalleryResponse>('GET', `${LIST}?lang=${language}`)).body.entries;
const named = (entries: VisitorGalleryResponse['entries'], id: string) => entries.find((entry) => entry.id === id)!;
const load = (address: string, headers: Record<string, string> = {}) => world.widget(address, { headers: { 'sec-fetch-dest': 'iframe', ...headers } });

describe('what a visitor sees', () => {
  it('is the starters and the ideas that come with the server, and no entry of its people', async () => {
    await open();
    await new Library(world).offer('alice');
    const english = await listed();
    expect(new Set(english.map(({ id }) => id.replace(/^(st_|gi_product_).*/, '$1')))).toEqual(new Set(['st_', 'gi_product_']));
    expect(JSON.stringify(english)).not.toMatch(/"taken"|"mine"|"onBoard"|"proposal"|"offeredAt"|alice|bob|Tally/);
    const weather = named(english, 'st_weather');
    expect(weather.example).not.toBeNull();
    // The preview is the same in every language: its frame says which one it wants.
    expect(weather.preview).toBe(`${world.widgetOrigin}/gallery/s/weather/${weather.version}/`);
    const german = named(await listed('de'), 'st_weather');
    expect([german.title, german.preview]).toEqual(['Wetter', weather.preview]);
  });

  it('is the same for who is signed in, sets no cookie, and is kept for a minute', async () => {
    await open();
    const [without, signedIn] = [await world.request('GET', LIST), await world.request('GET', LIST, { as: 'bob' })];
    expect(await signedIn.text()).toBe(await without.text());
    for (const { headers } of [without, signedIn]) expect(['set-cookie', 'cache-control', 'vary', 'etag'].map((name) => headers.get(name))).toEqual([null, 'public, max-age=60', null, without.headers.get('etag')]);
    expect((await world.request('GET', LIST, { headers: { 'if-none-match': without.headers.get('etag')! } })).status).toBe(304);
  });

  it('is only read, and so many times in a minute from one address', async () => {
    await open();
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const refused = await world.request(method, LIST, { body: {} });
      expect([refused.status, refused.headers.get('set-cookie')], method).toEqual([expect.toBeOneOf([404, 405]), null]);
    }
    expect((await world.request('HEAD', LIST)).status).toBe(200);
    await world.pass(60_000);
    for (let i = 0; i < REQUESTS_PER_MINUTE; i++) expect((await world.request('GET', LIST)).status, `${i}`).toBe(200);
    const refused = await world.request('GET', LIST);
    expect([refused.status, refused.headers.get('retry-after')]).toEqual([429, '60']);
  });
});

describe('a preview for visitors', () => {
  it('is a tile like every other, the same for everybody, which a browser keeps for a day', async () => {
    await open();
    const entries = await listed();
    // The rules of a tile's document, as the preview of somebody with an account has them.
    const own = await load((await new Library(world).entry('bob', 'st_weather')).preview!);
    for (const { id, preview } of [named(entries, 'st_weather'), entries.find(({ id }) => id.startsWith('gi_product_'))!]) {
      const shown = await load(`${preview}?locale=en-GB`);
      expect(shown.status, id).toBe(200);
      for (const rule of ['content-security-policy', 'permissions-policy']) expect(shown.headers.get(rule), `${id}: ${rule}`).toBe(own.headers.get(rule));
      expect([shown.headers.get('cache-control'), shown.headers.get('set-cookie')]).toEqual(['public, max-age=86400, immutable', null]);
      const html = await shown.text();
      expect(html).toContain('data-board-sdk');
      expect(html).not.toMatch(/\balice\b|\bbob\b|br_|bw_|board_session/);
      expect((await load(`${preview}?locale=en-GB`, { cookie: 'board_session=whatever', 'if-none-match': shown.headers.get('etag')! })).status).toBe(304);
      expect((await load(preview, { 'sec-fetch-dest': 'document' })).status, 'as a page of its own').toBe(403);
    }
  });

  it('is in the language that its frame asks for, and in English for one that asks for none', async () => {
    await open();
    const { preview } = named(await listed(), 'st_todo');
    const shown = async (query: string) => {
      const answer = await load(`${preview}${query}`);
      const html = await answer.text();
      return { german: html.includes('Aufgaben'), said: /"lang":"(en|de)"/.exec(html)?.[1], etag: answer.headers.get('etag') };
    };
    const [german, english, plain] = [await shown('?locale=de'), await shown('?locale=en'), await shown('')];
    expect([german, english, plain]).toMatchObject([{ german: true, said: 'de' }, { german: false, said: 'en' }, { german: false, said: undefined }]);
    expect(new Set([german.etag, english.etag, plain.etag]).size).toBe(3);
  });

  it('is at no other address: not of an entry of somebody here, another version or a longer one, nor of a starter that was hidden', async () => {
    await open();
    const { id } = await new Library(world).offer('alice');
    const { preview, version } = named(await listed(), 'st_weather');
    const gone = async (address: string) => {
      const answer = await load(address);
      expect([answer.status, answer.headers.get('cache-control')], address).toEqual([404, 'no-store']);
    };
    for (const name of [`e/${id}/1`, `s/${id}/1`, `g/${id}/1`, 's/tally/1', 's/no-such-starter/1', 'g/gi_product_no-such-idea/1', `s/st_weather/${version}`]) await gone(`/gallery/${name}/`);
    for (const other of [`${version + 1}`, `0${version}`, `${version}/en`]) await gone(`/gallery/s/weather/${other}/`);
    await gone(`${preview}?u=alice`);
    await world.admin('library', 'remove', 'st_weather');
    await gone(preview);
  });
});

it.each(['invite', 'closed'])('a server that is %s has nothing for visitors, as if it did not know these addresses', async (registration) => {
  await open(registration);
  expect((await world.api('GET', LIST)).body).toEqual({ error: { code: 'not_found', message: `no endpoint GET ${LIST}` } });
  expect((await world.api('POST', LIST, { body: {} })).status).toBe(404);
  const { version } = await new Library(world).entry('alice', 'st_weather');
  expect((await load(`/gallery/s/weather/${version}/`)).status).toBe(404);
});
