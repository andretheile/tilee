// Looking for a tile by its words, on a server without the service that knows meanings: a builder looks
// through its person's own tiles and the library before it makes a new one, and the gallery through the
// library alone.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Agents } from '../support/agents.ts';
import { codeOf } from '../support/asks-world.ts';
import { publish } from '../support/board.ts';
import { asRun, Library, tally } from '../support/library.ts';
import { findsIn, found, GLUCOSE, HIVES, tiles } from '../support/searching.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const AT = '2026-12-10T10:00:00.000Z';
const HOUR = 60 * 60_000;
const SEARCHES_PER_MINUTE = 30;

let world: World;
let library: Library;
beforeEach(async () => {
  world = await createWorld({ at: AT });
  await world.addUsers('alice', 'bob');
  library = new Library(world);
});
afterEach(closeWorlds);

const search = (q: unknown, as = 'alice') => world.api('POST', '/api/widgets/search', { as, body: { q } });
const gallery = (q: string, as = 'alice') => world.api('GET', `/api/library?q=${encodeURIComponent(q)}`, { as });

describe('a search among one’s tiles and the library', () => {
  it('finds a tile when all its words are the tile’s, and one’s own before an entry that fits as well; three at most', async () => {
    await publish(world, 'alice', tiles({ hives: HIVES, glucose: GLUCOSE, forecast: { title: 'Weather', description: 'Rain and wind' } }));
    expect((await search('honey hives')).body).toEqual({ by: 'words', matches: [{ kind: 'own', widget: 'hives', ...HIVES, score: null }] });
    expect(await findsIn(search('honey snow'))).toEqual([]);

    const { by, matches } = (await search('weather')).body;
    expect([by, found(matches)]).toEqual(['words', ['forecast', 'st_weather']]);
    expect(matches[1]).toMatchObject({ kind: 'entry', score: null, entry: { id: 'st_weather', starter: true, title: 'Weather', hasScript: true, contacts: ['api.open-meteo.com'] } });
    // A starter is found by the words of either language.
    expect(await findsIn(search('Wetter'))).toEqual(['st_weather']);
    await publish(world, 'alice', tiles({ a: { title: 'Weather one' }, b: { title: 'Weather two' }, c: { title: 'Weather three' }, d: { title: 'Weather four' } }));
    expect(await findsIn(search('weather'))).toHaveLength(3);
  });

  it('leaves out the entry that a tile of theirs was taken from; the gallery still has it', async () => {
    await publish(world, 'alice', tiles({ weather: { title: 'Weather', from: { entry: 'st_weather', version: 1, by: 'Tilee' } } }));
    expect(await findsIn(search('weather'))).toEqual(['weather']);
    expect((await gallery('weather')).body.entries.map(({ id }: { id: string }) => id)).toContain('st_weather');
  });

  it('is for one to 500 characters', async () => {
    for (const q of [undefined, '', '   ', 42, 'x'.repeat(501), ['weather']]) {
      const refused = await search(q);
      expect([refused.status, codeOf(refused)], JSON.stringify(q)).toEqual([400, 'invalid_body']);
    }
    expect((await world.api('POST', '/api/widgets/search', { as: 'alice', body: 'not json' })).status).toBe(400);
    expect((await search('x'.repeat(500))).status).toBe(200);
  });
});

describe('a search in the gallery', () => {
  it('finds the entries of the library by their title, description or a word they are filed under, and no tile that was not offered', async () => {
    await publish(world, 'alice', tiles({ list: { title: 'My shopping list' } }));
    await library.offer('bob', 'tally', tally({}, { title: 'Shopping tally', description: 'What is in the basket' }));
    const { by, entries } = (await gallery('shopping')).body;
    expect(by).toBe('words');
    expect(entries.map(({ title }: { title: string }) => title)).toEqual(expect.arrayContaining(['Shopping list', 'Shopping tally']));
    expect(entries.every(({ id }: { id: string }) => /^(st|le)_/.test(id))).toBe(true);
    expect(entries.find(({ title }: { title: string }) => title === 'Shopping tally')).toMatchObject({ by: { name: 'Bob Example' }, mine: false, score: null });
    expect((await gallery('groceries')).body.entries.map(({ id }: { id: string }) => id)).toContain('st_shopping');
    for (const q of ['', 'x'.repeat(501)]) expect((await gallery(q)).status, `${q.length} characters`).toBe(400);
  });

  it('finds 24 at most', async () => {
    for (let i = 0; i < 26; i++) {
      if (i > 0 && i % 10 === 0) await world.pass(HOUR);
      await library.offer('bob', `copy${i}`, tally({}, { title: `Copy ${i} of a beekeeper’s diary` }));
    }
    expect((await gallery('beekeeper')).body.entries).toHaveLength(24);
  }, 30_000);
});

describe('who may search', () => {
  it('is a person and their builder, not the assistant, a workspace or somebody who is not signed in', async () => {
    const agents = await Agents.of(world, 'alice');
    await publish(world, 'alice', tiles({ hives: HIVES }));
    const refused = async (init: { token?: string }) => {
      const answer = await world.api('POST', '/api/widgets/search', { ...init, body: { q: 'honey' } });
      return [answer.status, codeOf(answer)];
    };
    const builder = asRun(world, await agents.chat('alice', 'builder'));
    expect(await findsIn(builder('POST', '/api/widgets/search', { body: { q: 'honey' } }))).toEqual(['hives']);
    expect(await refused({ token: (await agents.chat('alice')).token })).toEqual([403, 'token_not_allowed']);
    expect(await refused({ token: 'alice' })).toEqual([403, 'token_not_allowed']);
    for (const init of [{}, { token: `br_${'x'.repeat(43)}` }]) expect((await refused(init))[0]).toBe(401);
    expect((await world.api('GET', '/api/widgets/search', { as: 'alice' })).status).toBe(404);
  });

  it('may do so thirty times in a minute, both ways together', async () => {
    for (let i = 0; i < SEARCHES_PER_MINUTE / 2; i++) for (const one of [search, gallery]) expect((await one(`weather ${i}`)).status).toBe(200);
    for (const one of [search, gallery]) {
      const refused = await one('weather');
      expect([refused.status, codeOf(refused)]).toEqual([429, 'rate_limited']);
      expect((await one('weather', 'bob')).status).toBe(200);
    }
  });
});
