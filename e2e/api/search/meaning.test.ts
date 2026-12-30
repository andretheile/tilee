// Looking for a tile by what it is about, with the service that turns texts into vectors: the best first,
// each person’s own tiles and the library, and nothing of what others have. What only has the words comes
// after that. Without the service, or while a tile is not read yet, the words alone decide, so that none is
// missed.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { Library, tally } from '../support/library.ts';
import { CHOIR, findsIn, found, GLUCOSE, HIVES, tiles } from '../support/searching.ts';
import { SearchService } from '../support/search-service.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const ABOUT_HIVES = 'honey varroa mites and queens of each hive';
const ABOUT_GLUCOSE = 'blood sugar readings and insulin doses';

let service: SearchService;
let world: World;
beforeEach(async () => {
  service = await SearchService.start();
  world = await createWorld({ env: { EMBED_URL: service.address } });
  await world.addUsers('alice', 'bob');
});
afterEach(async () => {
  await closeWorlds();
  await service.close();
});

const search = (q: string, as = 'alice') => world.api('POST', '/api/widgets/search', { as, body: { q } });
const gallery = (q: string, as = 'alice') => world.api('GET', `/api/library?q=${encodeURIComponent(q)}`, { as });

describe('with the service', () => {
  it('a search finds what is alike, with how much, and nothing where nothing is', async () => {
    await publish(world, 'alice', tiles({ hives: HIVES, choir: CHOIR }));
    await world.round('index');
    expect((await search(ABOUT_HIVES)).body).toEqual({ by: 'meaning', matches: [{ kind: 'own', widget: 'hives', ...HIVES, score: expect.any(Number) }] });
    expect((await search('build me something completely different')).body).toEqual({ by: 'meaning', matches: [] });
    // The service gets the question as it is, and nothing about who asks.
    expect(service.requests.filter(({ task }) => task === 'query')).toEqual([{ task: 'query', texts: [ABOUT_HIVES] }, { task: 'query', texts: ['build me something completely different'] }]);
  });

  it('a word that a tile has finds it, after what is alike and without how much', async () => {
    await publish(world, 'alice', tiles({ hives: HIVES, honey: { title: 'Jars', description: 'What is left in the cellar' } }));
    await world.round('index');
    expect((await search('honey')).body).toMatchObject({ by: 'meaning', matches: [{ widget: 'hives', score: expect.any(Number) }, { widget: 'honey', score: null }] });
    // One of the words that a starter is filed under, which the service does not read.
    expect((await gallery('groceries')).body).toMatchObject({ by: 'meaning', entries: [{ id: 'st_shopping', score: null }] });
  });

  it('it finds an entry of the library for everybody, until the entry goes', async () => {
    const library = new Library(world);
    const { id } = await library.offer('bob', 'hives', tally({}, HIVES));
    await world.round('index');
    expect((await search(ABOUT_HIVES)).body).toMatchObject({ by: 'meaning', matches: [{ kind: 'entry', entry: { id, by: { name: 'Bob Example' }, mine: false }, score: expect.any(Number) }] });
    expect((await gallery(ABOUT_HIVES)).body).toMatchObject({ by: 'meaning', entries: [{ id, score: expect.any(Number) }] });
    await library.withdraw('bob', id);
    expect(await findsIn(search(ABOUT_HIVES))).toEqual([]);
  });

  it('a person who acts for a page account finds its tiles, and who visits that page does not', async () => {
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'projectx', name: 'Project X' } })).status).toBe(201);
    await publish(world, 'projectx', tiles({ glucose: GLUCOSE }));
    await publish(world, 'bob', tiles({ choir: CHOIR }));
    await world.round('index');
    expect((await world.api('POST', '/api/session/act-as', { as: 'alice', body: { handle: 'projectx' } })).status).toBe(200);
    expect(await findsIn(search(ABOUT_GLUCOSE))).toEqual(['glucose']);
    expect((await world.api('DELETE', '/api/session/act-as', { as: 'alice' })).status).toBe(200);
    for (const as of ['alice', 'bob']) expect(await findsIn(search(ABOUT_GLUCOSE, as)), as).toEqual([]);
  });
});

describe('by its words', () => {
  const byWords = { by: 'words', matches: [{ kind: 'own', widget: 'hives', ...HIVES, score: null }] };

  it('a search goes while the service is away, loads or takes too long', async () => {
    await publish(world, 'alice', tiles({ hives: HIVES, choir: CHOIR }));
    await world.round('index');
    for (const state of ['down', 'loading'] as const) {
      service.state = state;
      expect((await search('honey')).body, state).toEqual(byWords);
    }
    service.state = 'ready';
    service.delayMs = 60_000;
    expect((await search('honey')).body).toEqual(byWords);
    service.delayMs = 0;
    expect((await search(ABOUT_HIVES)).body.by).toBe('meaning');
  }, 20_000);

  it('a search goes while a tile of who asks, or an entry of the library, is not read yet', async () => {
    await publish(world, 'alice', tiles({ choir: CHOIR }));
    await world.round('index');
    expect((await search(ABOUT_HIVES)).body.by).toBe('meaning');
    service.holdsDocuments = true;
    await publish(world, 'alice', tiles({ choir: CHOIR, hives: HIVES }));
    expect((await search('honey')).body).toEqual(byWords);
    // Somebody else's search is as before.
    expect((await search(ABOUT_HIVES, 'bob')).body.by).toBe('meaning');
    service.holdsDocuments = false;
    await world.round('index');
    service.holdsDocuments = true;
    const { id } = await new Library(world).offer('bob', 'glucose', tally({}, GLUCOSE));
    const { by, matches } = (await search('insulin')).body;
    expect([by, found(matches)]).toEqual(['words', [id]]);
    service.holdsDocuments = false;
    await world.round('index');
    expect((await search(ABOUT_GLUCOSE)).body.by).toBe('meaning');
  });
});

describe('what others have', () => {
  it('is never found, counted or hinted at: every answer is the same with it and without it', async () => {
    await publish(world, 'bob', tiles({ choir: CHOIR, hives: { ...HIVES, title: 'Bienen' } }));
    await world.round('index');
    const answers = async () => {
      const all: unknown[] = [];
      // The address of a preview is sealed anew for every answer.
      for (const q of [ABOUT_GLUCOSE, 'insulin', ABOUT_HIVES, 'songs and rehearsals of the choir']) all.push(JSON.parse(JSON.stringify([(await search(q, 'bob')).body, (await gallery(q, 'bob')).body], (key, value) => (key === 'preview' ? undefined : value))));
      return all;
    };
    const alone = await answers();
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`insulin-${i}`, { ...GLUCOSE, title: `Insulin ${i}` }]));
    await publish(world, 'alice', tiles({ glucose: GLUCOSE, choir2: CHOIR, ...many }));
    await world.round('index');
    // One of hers that is not read yet changes nothing for him either.
    service.holdsDocuments = true;
    await publish(world, 'alice', tiles({ glucose: GLUCOSE, choir2: CHOIR, ...many, extra: HIVES }));
    expect(await answers()).toEqual(alone);
    expect(JSON.stringify((await search(ABOUT_HIVES)).body)).not.toContain('Bienen');
    service.state = 'down';
    expect((await search('insulin', 'bob')).body).toEqual({ by: 'words', matches: [] });
  });

  it('and nothing of a tile or of a question is written to the log', async () => {
    const secret = 'zebracorn';
    const about = (more: string) => tiles({ hives: { ...HIVES, description: `${secret} ${more}`, page: `<p>${secret}</p>` } });
    await publish(world, 'alice', about('one'));
    await world.round('index');
    await search(`${secret} pollen`);
    service.state = 'down';
    await publish(world, 'alice', about('two'));
    await world.round('index');
    await search(`${secret} pollen`);
    await world.settled();
    const log = world.log.join('\n');
    expect(log).not.toBe('');
    expect(log).not.toContain(secret);
    expect(log).not.toContain('pollen');
  });
});
