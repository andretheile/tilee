// How much the server fetches and keeps of the scripts that tiles load: for one account, for the copies that
// a person only looks at, and for everybody together, with a share that is left to small accounts. The bounds
// are too large to be filled by hand, so a test notes in the database that they nearly are.

import { afterEach, describe, expect, it } from 'vitest';
import { at } from '../support/code-hosts.ts';
import { Library, tally } from '../support/library.ts';
import { idFor } from '../support/numbers.ts';
import { importing, numbered, pageWith, TileLibraries } from '../support/tile-libraries.ts';
import { waitFor } from '../support/wait.ts';

const MB = 1024 * 1024;
/** What one account may keep and have fetched in a day; the copies it looks at; everybody together. */
const OWN = { files: 1000, bytes: 64 * MB, dayFetches: 400, dayBytes: 128 * MB };
const LOOKED_AT = { files: 250, bytes: 16 * MB, dayFetches: 100, dayBytes: 32 * MB };
const ALL = { files: 20_000, bytes: 2048 * MB, dayFetches: 5000, dayBytes: 1024 * MB };

let tiles: TileLibraries;
afterEach(() => tiles?.close());

const today = async () => new Date(await tiles.world.now()).toISOString().slice(0, 10);
/** So much was fetched today for the person's tiles, or for the copies they looked at. */
async function fetchedFor(who: string, day: { fetches?: number; bytes?: number; shown_fetches?: number; shown_bytes?: number }): Promise<void> {
  const all = { fetches: 0, bytes: 0, shown_fetches: 0, shown_bytes: 0, ...day };
  tiles.world.db.prepare('INSERT OR REPLACE INTO tile_library_days (user_id, day, fetches, bytes, shown_fetches, shown_bytes) VALUES (?, ?, ?, ?, ?, ?)').run(idFor(who), await today(), all.fetches, all.bytes, all.shown_fetches, all.shown_bytes);
}
/** So much was fetched today for everybody. */
async function fetchedForAll({ fetches = 0, bytes = 0 }: { fetches?: number; bytes?: number }): Promise<void> {
  tiles.world.db.prepare('INSERT OR REPLACE INTO tile_library_hub_days (day, fetches, bytes) VALUES (?, ?, ?)').run(await today(), fetches, bytes);
}
/** The server keeps a package of so many files, of so many bytes together; its first file names all others. */
async function keeps(name: string, files: number, bytes = files): Promise<string> {
  const { db } = tiles.world;
  const now = await tiles.world.now();
  const paths = numbered(name, files);
  const file = db.prepare("INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES (?, 'kept', ?, ?, '', ?, 0)");
  const part = db.prepare('INSERT INTO tile_library_parts (parent, path) VALUES (?, ?)');
  db.exec('BEGIN');
  for (const [i, path] of paths.entries()) {
    file.run(path, i === 0 ? bytes - files + 1 : 1, '0'.repeat(64), now);
    if (i > 0) part.run(paths[0]!, path);
  }
  db.exec('COMMIT');
  return paths[0]!;
}
/** Which of these scripts were fetched, by their number. */
const fetched = (scripts: string[]) => scripts.flatMap((script, i) => (tiles.asked(script) > 0 ? [i] : []));
const why = async (who: string) => (await tiles.missing(who)).map(({ level, code, reason }) => [level, code, reason?.slice('library.bound.'.length)]);

const SCRIPTS = numbered('script', 3);
async function start(...people: string[]): Promise<void> {
  tiles = await TileLibraries.start(people);
  tiles.have(SCRIPTS);
}

describe('one account', () => {
  it('keeps at most 1000 files', async () => {
    await start('alice', 'bob');
    const package_ = await keeps('kept', OWN.files - 2);
    await tiles.stores('alice', pageWith(package_, ...SCRIPTS));
    expect(fetched(SCRIPTS)).toEqual([0, 1]);
    expect(await tiles.missing('alice')).toEqual([
      { level: 'warning', code: 'not_fetched', reason: 'library.bound.account', message: `${at(SCRIPTS[2]!)} is not fetched for now, so the tile is shown without it: this account's tiles already name as much as the server keeps for one account (64 MB)` },
    ]);
    // Another account has bounds of its own.
    await tiles.stores('bob', pageWith(...SCRIPTS));
    expect([fetched(SCRIPTS), await tiles.missing('bob')]).toEqual([[0, 1, 2], []]);
  });

  it('keeps at most 64 MB', async () => {
    await start('alice');
    const package_ = await keeps('kept', 1, OWN.bytes);
    await tiles.stores('alice', pageWith(package_, SCRIPTS[0]!));
    expect([fetched(SCRIPTS), await why('alice')]).toEqual([[], [['warning', 'not_fetched', 'account']]]);
  });

  it.each([
    ['400 files', { fetches: OWN.dayFetches - 1 }, [0]],
    ['128 MB', { bytes: OWN.dayBytes }, []],
  ])('has at most %s fetched in a day, and the rest the next day', async (_, day, first) => {
    await start('alice', 'bob');
    await fetchedFor('alice', day);
    await tiles.stores('alice', pageWith(...SCRIPTS));
    expect([fetched(SCRIPTS), await why('alice')]).toEqual([first, SCRIPTS.slice(first.length).map(() => ['warning', 'not_fetched', 'day'])]);
    await tiles.world.pass(24 * 3_600_000);
    await tiles.board('alice');
    expect([fetched(SCRIPTS), await tiles.missing('alice')]).toEqual([[0, 1, 2], []]);
  });

  it('has of a script in turn what it has room for, and an account with room takes the rest', async () => {
    const root = '/npm/tree@1.0.0/index.js';
    const parts = numbered('tree', 10);
    await start('alice', 'bob');
    tiles.have(parts);
    tiles.have(root, importing(...parts));
    await fetchedFor('alice', { fetches: OWN.dayFetches - 3 });
    await tiles.stores('alice', pageWith(root));
    expect(fetched(parts)).toHaveLength(2);
    // It may name more than one of the parts.
    expect([...new Set((await why('alice')).map(String))]).toEqual(['warning,part_not_fetched,day']);
    await tiles.stores('bob', pageWith(root));
    expect(fetched(parts)).toHaveLength(10);
    expect([await tiles.missing('bob'), await tiles.missing('alice')]).toEqual([[], []]);
  });
});

describe('the copies that a person looks at', () => {
  const NOTICE = { en: 'Some scripts of this tile are not fetched for previews at the moment, so this preview shows it without them.', de: 'Einige Skripte dieser Kachel werden für Vorschauen gerade nicht geholt, darum fehlen sie in dieser Vorschau.' };
  /** The person looks at a copy of a tile, and gets its page. */
  async function looksAt(who: string, page: string, lang: 'en' | 'de' = 'en'): Promise<string> {
    const { preview } = (await tiles.world.api('GET', `/api/library/prepared/tally?lang=${lang}`, { as: who })).body ?? {};
    if (preview === undefined) {
      await new Library(tiles.world).upload(who, 'tally', tally({ 'index.html': page }));
      return looksAt(who, page, lang);
    }
    const shown = await tiles.world.widget(preview.slice(tiles.world.widgetOrigin.length), { headers: { 'sec-fetch-dest': 'iframe' } });
    expect(shown.status).toBe(200);
    await tiles.world.settled();
    return shown.text();
  }

  it.each([
    ['100 files are fetched in a day', { shown_fetches: LOOKED_AT.dayFetches - 1 }, [0]],
    ['32 MB are fetched in a day', { shown_bytes: LOOKED_AT.dayBytes }, []],
  ])('are a bound of their own: at most %s; the page that is shown says so', async (_, day, first) => {
    await start('alice');
    await fetchedFor('alice', day);
    const page = pageWith(SCRIPTS[0]!, SCRIPTS[1]!);
    const shown = await looksAt('alice', page);
    expect(fetched(SCRIPTS)).toEqual(first);
    expect(shown.slice(0, shown.lastIndexOf('</body>'))).toContain(NOTICE.en);
    expect(await looksAt('alice', page, 'de')).toContain(NOTICE.de);
    // The person's own tile that names the same gets it, and the copy with it.
    await tiles.stores('alice', page);
    expect(fetched(SCRIPTS)).toEqual([0, 1]);
    expect(await looksAt('alice', page)).not.toContain('data-tilee-preview-notice');
  });

  it.each([
    ['250 files', LOOKED_AT.files - 1, LOOKED_AT.files - 1, [0]],
    ['16 MB', 1, LOOKED_AT.bytes, []],
  ])('keep at most %s, on whatever day; what a tile names is not counted', async (_, files, bytes, first) => {
    await start('alice');
    const page = pageWith(await keeps('shown', files, bytes), SCRIPTS[0]!, SCRIPTS[1]!);
    expect(await looksAt('alice', page)).toContain(first.length > 0 ? 'data-tilee-preview-notice' : NOTICE.en);
    expect(fetched(SCRIPTS)).toEqual(first);
    await tiles.world.pass(24 * 3_600_000);
    expect(await looksAt('alice', page)).toContain(NOTICE.en);
    expect(fetched(SCRIPTS)).toEqual(first);
    await tiles.stores('alice', pageWith(SCRIPTS[2]!));
    expect([fetched(SCRIPTS), await tiles.missing('alice')]).toEqual([[...first, 2], []]);
  });
});

describe('everybody together', () => {
  const WAYS: [string, string, (share: number) => Promise<unknown>][] = [
    ['5000 files are fetched in a day', 'hub_day', (share) => fetchedForAll({ fetches: ALL.dayFetches * share })],
    ['1 GB is fetched in a day', 'hub_day', (share) => fetchedForAll({ bytes: Math.ceil(ALL.dayBytes * share) })],
    ['20000 files are kept', 'hub', (share) => keeps('all', ALL.files * share)],
    ['2 GB are kept', 'hub', (share) => keeps('all', 1, Math.ceil(ALL.bytes * share))],
  ];

  it.each(WAYS)('at most %s', async (_, bound, fill) => {
    await start('alice');
    await fill(1);
    await tiles.stores('alice', pageWith(SCRIPTS[0]!));
    expect([fetched(SCRIPTS), await why('alice')]).toEqual([[], [['warning', 'not_fetched', bound]]]);
  });

  it.each(WAYS)('at most %s, and the last fifth of it is for the tiles of small accounts', async (_, bound, fill) => {
    await start('mona', 'bob');
    await fill(0.8);
    // Mona has more than an eighth of what an account may have.
    await fetchedFor('mona', { fetches: OWN.dayFetches / 8, bytes: OWN.dayBytes / 8 });
    await tiles.stores('mona', pageWith(await keeps('mona', 1 + OWN.files / 8, OWN.bytes / 8), SCRIPTS[0]!));
    expect([fetched(SCRIPTS), await why('mona')]).toEqual([[], [['warning', 'not_fetched', bound]]]);
    await tiles.stores('bob', pageWith(SCRIPTS[1]!));
    expect([fetched(SCRIPTS), await tiles.missing('bob')]).toEqual([[1], []]);
    // What a person looks at is no tile of theirs.
    await new Library(tiles.world).upload('bob', 'tally', tally({ 'index.html': pageWith(SCRIPTS[2]!) }));
    const { preview } = await new Library(tiles.world).prepared('bob');
    expect(await (await tiles.world.widget(preview.slice(tiles.world.widgetOrigin.length), { headers: { 'sec-fetch-dest': 'iframe' } })).text()).toContain('data-tilee-preview-notice');
    await tiles.world.settled();
    expect(fetched(SCRIPTS)).toEqual([1]);
  });

  it('is what the operator sees: what is kept and was fetched today, and who has the most of it', async () => {
    await start('mona', 'bob');
    await tiles.stores('mona', pageWith(...SCRIPTS));
    tiles.have('/npm/bobs@1.0.0/x.js');
    await tiles.stores('bob', pageWith('/npm/bobs@1.0.0/x.js'));
    const listed = await tiles.world.admin('mirror', 'list');
    expect(listed).toContain('Kept: 4 of 20000 (0%) files');
    expect(listed).toContain('Fetched today (UTC): 4 of 5000 (0%) fetches');
    expect(listed).toMatch(/Holding the most \(own tiles: bound 1000 files, 64\.0 MB; previews: bound 250 files, 16\.0 MB\):\n {2}mona {2}3 files, 0\.0 MB; previews 0 files, 0\.0 MB\n {2}bob {2}1 files/);
    expect(listed).toMatch(/Fetched the most today[^\n]*\n {2}mona {2}3 fetches[^\n]*\n {2}bob {2}1 fetches/);
    expect(listed).toContain('Blocked: nothing.');
    expect(await tiles.world.admin('mirror')).toBe(listed);
    // An account that goes takes nothing off the day.
    tiles.world.db.prepare('DELETE FROM users WHERE id = ?').run(idFor('mona'));
    expect(await tiles.world.admin('mirror')).toContain('Fetched today (UTC): 4 of 5000');
  });
});

describe('those who load and do not read', () => {
  const LARGE = '/npm/large@1.0.0/large.js';
  const SMALL = '/npm/small@1.0.0/small.js';
  const start = async () => {
    tiles = await TileLibraries.start(['alice']);
    // More than the buffers of a connection take that nobody reads from.
    tiles.have(LARGE, `/*${'x'.repeat(10 * MB - 8)}*/`);
    tiles.have(SMALL);
    await tiles.stores('alice', pageWith(LARGE, SMALL));
  };
  /** So many load the large script from this address and read nothing of it: their statuses. */
  async function holds(count: number, from: string): Promise<{ statuses: number[]; letGo: () => Promise<unknown> }> {
    const answers = await Promise.all(Array.from({ length: count }, () => tiles.loads(LARGE, {}, { from })));
    return { statuses: answers.map(({ status }) => status), letGo: () => Promise.all(answers.map((answer) => answer.body?.cancel())) };
  }
  const count = (statuses: number[], status: number) => statuses.filter((one) => one === status).length;

  it('hold 8 places of an address, and of a /48 of the newer ones; everybody else is answered', async () => {
    await start();
    const [old, new_, neighbour] = [await holds(12, '198.51.100.1'), await holds(6, '2001:db8:0:1::1'), await holds(6, '2001:db8:0:2::1')];
    try {
      expect([count(old.statuses, 200), count(old.statuses, 503)]).toEqual([8, 4]);
      expect([count(new_.statuses, 200), count(neighbour.statuses, 200), count(neighbour.statuses, 503)]).toEqual([6, 2, 4]);
      const refused = await tiles.loads(SMALL, {}, { from: '198.51.100.1' });
      expect([refused.status, refused.headers.get('retry-after'), refused.headers.get('cache-control')]).toEqual([503, '5', 'no-store']);
      for (const from of ['203.0.113.7', '2001:db8:1::1']) {
        const answer = await tiles.loads(LARGE, {}, { from });
        expect([answer.status, (await answer.arrayBuffer()).byteLength]).toEqual([200, 10 * MB - 4]);
      }
    } finally {
      for (const { letGo } of [old, new_, neighbour]) await letGo();
    }
    // Once they went, the address is answered again.
    await waitFor(async () => (await tiles.loads(SMALL, {}, { from: '198.51.100.1' })).status === 200);
  }, 60_000);

  it('hold 128 places together; what sends no script is answered', async () => {
    await start();
    const etag = (await tiles.loads(LARGE, {}, { method: 'HEAD' })).headers.get('etag')!;
    const all = [];
    for (let i = 0; i < 16; i++) all.push(await holds(8, `198.51.100.${i + 10}`));
    try {
      expect(count(all.flatMap(({ statuses }) => statuses), 200)).toBe(128);
      const from = '203.0.113.1';
      expect((await tiles.loads(SMALL, {}, { from })).status).toBe(503);
      expect((await tiles.loads(LARGE, { 'if-none-match': etag }, { from })).status).toBe(304);
      expect((await tiles.loads(LARGE, {}, { method: 'HEAD', from })).status).toBe(200);
    } finally {
      for (const { letGo } of all) await letGo();
    }
  }, 60_000);
});
