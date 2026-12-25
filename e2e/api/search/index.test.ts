// The vectors that the server keeps of everybody's tiles and of the library: made in rounds, one text at a
// time, only of what changed, and gone with what they are of. No upload waits for them.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { createDeletingWorld, deleted } from '../support/deletions.ts';
import { Library, tally } from '../support/library.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { idFor } from '../support/numbers.ts';
import { CHOIR, GLUCOSE, HIVES, tiles } from '../support/searching.ts';
import { SearchService } from '../support/search-service.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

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

const vectorsOf = (handle: string) => world.db.prepare('SELECT widget, part, text_hash, model, vector FROM widget_vectors WHERE user_id = ? ORDER BY widget, part').all(idFor(handle)) as { widget: string; part: number; text_hash: string; model: string; vector: Uint8Array }[];
const has = (handle: string) => vectorsOf(handle).map(({ widget }) => widget);
const entries = (where = '1') => (world.db.prepare(`SELECT entry_id, lang FROM library_vectors WHERE ${where} ORDER BY entry_id, lang`).all() as { entry_id: string; lang: string }[]).map(({ entry_id, lang }) => `${entry_id} ${lang}`.trim());

describe('the vectors of tiles', () => {
  it('are made of what each says of itself and of its page, one after the other', async () => {
    await publish(world, 'alice', tiles({ hives: { ...HIVES, page: '<!doctype html><style>p{color:red}</style><p>Bees at home</p><script>// swarm\n</script>' }, choir: CHOIR }));
    await publish(world, 'bob', tiles({ glucose: GLUCOSE }));
    service.delayMs = 5;
    await world.round('index');
    expect(service.maxAtOnce).toBe(1);
    expect([has('alice'), has('bob')]).toEqual([['choir', 'hives'], ['glucose']]);
    for (const { part, text_hash, model, vector } of vectorsOf('alice')) {
      expect([part, model, text_hash]).toEqual([0, expect.stringMatching(/^hash\+p\d+$/), expect.stringMatching(/^[0-9a-f]{64}$/)]);
      const numbers = new Float32Array(vector.slice().buffer);
      expect(numbers).toHaveLength(768);
      expect(Math.hypot(...numbers)).toBeCloseTo(1, 5);
    }
    expect(service.documents('Hives')).toEqual([`title: Hives | text: ${HIVES.description}\nBees at home\n// swarm`]);
  });

  it('are made again when a tile’s text changes and only then, and go at once with a tile that goes', async () => {
    await publish(world, 'alice', tiles({ hives: HIVES, choir: CHOIR }));
    await world.round('index');
    const sent = async (board: Record<string, string>) => {
      const before = service.requests.length;
      await publish(world, 'alice', board);
      await world.round('index');
      return service.requests.slice(before).map(({ texts }) => /^title: (.*?) \|/.exec(texts[0]!)?.[1]);
    };
    expect(await sent(tiles({ hives: { ...HIVES, page: '<!doctype html><style>p{color:red}</style><p>Hives</p>' }, choir: CHOIR }))).toEqual([]);
    expect(await sent(tiles({ hives: HIVES, choir: { ...CHOIR, description: 'Concerts too' } }))).toEqual(['Choir']);
    service.state = 'down';
    await publish(world, 'alice', tiles({ choir: CHOIR }));
    expect(has('alice')).toEqual(['choir']);
  });

  it('are not asked for again of a text that the service refused, until the text changes or the tile comes back; each person’s for themselves', async () => {
    service.refuses = 'Songs';
    const sent = async (handle: string, board: Parameters<typeof tiles>[0]) => {
      const before = service.documents('Choir').length;
      await publish(world, handle, tiles(board));
      await world.round('index');
      return service.documents('Choir').length - before;
    };
    expect(await sent('alice', { choir: CHOIR })).toBe(1);
    expect(await sent('alice', { choir: CHOIR, hives: HIVES })).toBe(0);
    expect(await sent('bob', { choir: CHOIR })).toBe(1);
    const other = { ...CHOIR, description: 'Songs and concerts' };
    expect(await sent('alice', { choir: other })).toBe(1);
    expect(await sent('alice', { hives: HIVES })).toBe(0);
    expect(await sent('alice', { choir: other })).toBe(1);
    expect(await sent('bob', { choir: CHOIR })).toBe(0);
    expect([has('alice'), has('bob')]).toEqual([[], []]);
  });

  it('go with the account', async () => {
    world = await createDeletingWorld({ env: { EMBED_URL: service.address } });
    for (const handle of ['alice', 'bob']) {
      await world.addUser(handle, undefined, { password: PASSWORD });
      await publish(world, handle, tiles({ hives: HIVES }));
    }
    await world.round('index');
    expect([has('alice'), has('bob')]).toEqual([['hives'], ['hives']]);
    const id = idFor('alice');
    await deleted(world as Awaited<ReturnType<typeof createDeletingWorld>>, 'alice');
    expect(world.db.prepare('SELECT COUNT(*) AS n FROM widget_vectors WHERE user_id = ?').get(id)).toEqual({ n: 0 });
    expect(has('bob')).toEqual(['hives']);
  });
});

describe('the vectors of the library', () => {
  it('are one of an entry and two of a starter, one for each language, and go with them', async () => {
    const library = new Library(world);
    const { id } = await library.offer('bob', 'hives', tally({}, HIVES));
    await world.round('index');
    expect(entries("entry_id LIKE 'le_%' OR entry_id = 'st_weather'")).toEqual([id, 'st_weather de', 'st_weather en']);
    // The next version takes the place of the one before.
    await library.offer('bob', 'hives', tally({}, { ...HIVES, title: 'Bees' }));
    await world.round('index');
    expect([entries("entry_id LIKE 'le_%'"), service.documents('Bees').length]).toEqual([[id], 1]);
    await library.withdraw('bob', id);
    await world.round('index');
    expect(entries("entry_id LIKE 'le_%'")).toEqual([]);
  });

  it('of what an operator removed, or what went while the server was away, are gone once it has started', async () => {
    const { id } = await new Library(world).offer('bob', 'hives', tally({}, HIVES));
    await world.round('index');
    await world.admin('library', 'remove', 'st_weather');
    await world.restart(() => {
      world.db.prepare('UPDATE library_entries SET removed_at = ? WHERE id = ?').run('2026-12-10T10:00:00.000Z', id);
      // A tile that the server came with once, and has no more.
      world.db.prepare("UPDATE library_vectors SET entry_id = 'st_nothing' WHERE entry_id = 'st_todo' AND lang = 'de'").run();
    });
    await world.round('index');
    expect(entries("entry_id LIKE 'le_%' OR entry_id IN ('st_weather', 'st_nothing')")).toEqual([]);
    expect(entries("entry_id = 'st_todo'")).toEqual(['st_todo de', 'st_todo en']);
  });
});

describe('the service', () => {
  it('may be away, slow or not ready: no upload waits for it, and it gets the texts when it is there', async () => {
    for (const state of ['down', 'loading'] as const) {
      service.state = state;
      await publish(world, 'alice', tiles({ hives: { ...HIVES, description: state } }));
      await world.round('index');
      expect(has('alice'), state).toEqual([]);
    }
    service.state = 'ready';
    service.holdsDocuments = true;
    await publish(world, 'alice', tiles({ hives: HIVES }));
    expect(has('alice')).toEqual([]);
    service.holdsDocuments = false;
    await world.round('index');
    expect(has('alice')).toEqual(['hives']);
  });

  it('gets what it missed when the server starts, and everything when a vector is of another preparation', async () => {
    service.state = 'down';
    await publish(world, 'alice', tiles({ hives: HIVES, choir: CHOIR }));
    await world.round('index');
    await world.restart(() => void (service.state = 'ready'));
    await world.round('index');
    expect(has('alice')).toEqual(['choir', 'hives']);
    const models = () => vectorsOf('alice').map(({ model }) => model);
    const now = models();
    await world.restart(() => void world.db.exec("UPDATE widget_vectors SET model = 'hash+p0'"));
    await world.round('index');
    expect(models()).toEqual(now);
  });

  it('gets everything again when it has another model, also one that it came back with', async () => {
    await publish(world, 'alice', tiles({ hives: HIVES }));
    await publish(world, 'bob', tiles({ glucose: GLUCOSE }));
    await world.round('index');
    const models = () => [...vectorsOf('alice'), ...vectorsOf('bob')].map(({ model }) => model.split('+')[0]);
    service.model = 'other@2';
    // One round finds out, and the next one does the work.
    for (let i = 0; i < 2; i++) await world.round('index');
    expect(models()).toEqual(['other@2', 'other@2']);
    service.state = 'down';
    await world.round('index');
    [service.state, service.model] = ['ready', 'other@3'];
    await world.round('index');
    expect(models()).toEqual(['other@3', 'other@3']);
  });

  it('is asked by itself, soon after an upload', async () => {
    world = await createWorld({ env: { EMBED_URL: service.address }, every: { index: 600_000 } });
    await world.addUsers('alice');
    await publish(world, 'alice', tiles({ hives: HIVES }));
    await waitFor(() => has('alice').length === 1);
    await publish(world, 'alice', tiles({ hives: HIVES, choir: CHOIR }));
    await waitFor(() => has('alice').length === 2);
  });
});
