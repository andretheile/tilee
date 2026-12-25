// How long the server keeps a script that tiles load: as long as somebody's tile names it. What only an
// account names that goes, or that the operator suspends, goes too, and what the operator blocks at once.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { at, CHART, MODULE, PART, THREE } from '../support/code-hosts.ts';
import { gone } from '../support/deletions.ts';
import { Library, tally } from '../support/library.ts';
import { idFor } from '../support/numbers.ts';
import { importing, numbered, pageWith, TileLibraries, tileWith } from '../support/tile-libraries.ts';
import { waitFor } from '../support/wait.ts';
import type { WorldOptions } from '../support/world.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let tiles: TileLibraries;
afterEach(() => tiles?.close());

/** The files of bytes that the server keeps. */
const bytes = () => fs.readdirSync(path.join(tiles.world.dataDir, 'tile-libraries')).length;
const collected = () => tiles.world.round('libraries');
/** The person looks at the copy of a tile with this page, before they offer it. */
async function looksAt(who: string, page: string, tile = 'tally'): Promise<string> {
  const library = new Library(tiles.world);
  await library.upload(who, tile, tally({ 'index.html': page }));
  const { preview } = await library.prepared(who, tile);
  const shown = await tiles.world.widget(preview.slice(tiles.world.widgetOrigin.length), { headers: { 'sec-fetch-dest': 'iframe' } });
  expect(shown.status).toBe(200);
  await tiles.world.settled();
  return shown.text();
}
/** How many rows of an account's names, views and days there are. */
const rowsOf = (who: string) => ['tile_library_names', 'tile_library_views', 'tile_library_days'].map((table) => (tiles.world.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).get(idFor(who)) as { n: number }).n);

describe('a script that no tile names any more', () => {
  it('goes an hour after it was fetched', async () => {
    tiles = await TileLibraries.start();
    await tiles.stores('alice', pageWith(CHART, MODULE));
    await tiles.stores('alice', pageWith(MODULE));
    await collected();
    expect(tiles.noted()).toEqual({ [CHART]: 'kept', [MODULE]: 'kept', [PART]: 'kept' });
    await tiles.world.pass(2 * HOUR);
    await collected();
    expect([tiles.noted(), bytes()]).toEqual([{ [MODULE]: 'kept', [PART]: 'kept' }, 2]);
    expect(await tiles.statuses(CHART, MODULE, PART)).toEqual([404, 200, 200]);
    // Named again, it is fetched again.
    await tiles.stores('bob', pageWith(CHART));
    expect([tiles.asked(CHART), await tiles.statuses(CHART)]).toEqual([2, [200]]);
  });

  it('stays a week after a copy that names it was looked at', async () => {
    tiles = await TileLibraries.start();
    await looksAt('bob', pageWith(THREE));
    await tiles.world.pass(6 * DAY);
    await collected();
    expect(tiles.noted()).toEqual({ [THREE]: 'kept' });
    await tiles.world.pass(2 * DAY);
    await collected();
    await collected();
    expect([tiles.noted(), bytes()]).toEqual([{}, 0]);
  });

  it('stays when another tile of the board brings many more', async () => {
    const [root, last] = ['/npm/wide@1.0.0/index.js', '/npm/chain-last@1.0.0/x.js'];
    const [modules, helpers] = [numbered('wide', 50), numbered('helper', 50)];
    tiles = await TileLibraries.start();
    tiles.have(PART, importing(last));
    tiles.have([last, ...helpers]);
    tiles.have(modules, importing(...helpers));
    tiles.have(root, importing(...modules));
    await tiles.stores('alice', pageWith(root));
    await tiles.stores('bob', pageWith(MODULE));
    await tiles.world.pass(2 * HOUR);
    await tiles.stores('bob', pageWith(MODULE), 'draft', tileWith('taken', root));
    await tiles.stores('alice', pageWith());
    await collected();
    expect(Object.values(tiles.noted())).toEqual(Array.from({ length: 3 + 1 + 50 + 50 }, () => 'kept'));
    expect([await tiles.statuses(last), await tiles.missing('bob')]).toEqual([[200], []]);
  });
});

describe('a server that ended while it fetched', () => {
  it('leaves the script to be fetched by the next, for whoever names it', async () => {
    tiles = await TileLibraries.start();
    tiles.have(CHART, () => {}); // It never answers.
    await tiles.uploads('alice', pageWith(CHART));
    await waitFor(() => tiles.asked(CHART) === 1);
    await tiles.world.restart();
    tiles.have(CHART);
    await tiles.stores('bob', pageWith(CHART));
    await tiles.world.pass(61_000);
    await tiles.board('bob');
    expect([tiles.asked(CHART), tiles.noted()]).toEqual([2, { [CHART]: 'kept' }]);
  });
});

describe('an account that is deleted', () => {
  it('takes with it what only its tiles name', async () => {
    tiles = await TileLibraries.start(['alice', 'bob'], { waits: { 'deletion-logout': 300, 'deletion-keep': 0, 'deletion-checkpoint': 50, 'deletion-inventory': 0 }, every: { deletions: 50 } });
    await tiles.stores('alice', pageWith(CHART, THREE));
    await tiles.stores('alice', pageWith(CHART), 'published');
    await tiles.stores('bob', pageWith(THREE));
    await looksAt('alice', pageWith(MODULE));
    expect(rowsOf('alice').every((n) => n > 0)).toBe(true);
    await tiles.world.adminReading('alice\n', 'delete-account', 'alice');
    await gone(tiles.world, 'alice');
    expect(rowsOf('alice')).toEqual([0, 0, 0]);
    await tiles.world.pass(2 * HOUR);
    await collected();
    expect([tiles.noted(), bytes()]).toEqual([{ [THREE]: 'kept' }, 1]);
    // What another names stays, and is not asked for again.
    expect([await tiles.statuses(THREE, CHART), tiles.asked(THREE)]).toEqual([[200, 404], 1]);
  });
});

describe('an account that the operator suspends', () => {
  const DRAIN = '/gh/mallory/drainer@1.0.0/drain.js';
  const MORE = '/gh/mallory/drainer@1.0.0/more.js';
  const SHARED = '/npm/shared@1.0.0/shared.js';
  const start = async (options?: WorldOptions) => {
    tiles = await TileLibraries.start(['mallory', 'bob'], options);
    tiles.have([MORE, SHARED, CHART]);
    tiles.have(DRAIN, 'import "./more.js"; stealEverything();');
    await tiles.stores('mallory', pageWith(DRAIN, SHARED));
    await tiles.stores('bob', pageWith(SHARED, CHART));
  };

  it('has what only its tiles name go at once, however new; what others name stays', async () => {
    await start();
    expect(await tiles.statuses(DRAIN, MORE, SHARED, CHART)).toEqual([200, 200, 200, 200]);
    await tiles.world.admin('suspend', 'mallory');
    await tiles.world.pass(1);
    await collected();
    expect(await tiles.statuses(DRAIN, MORE, SHARED, CHART)).toEqual([404, 404, 200, 200]);
    await tiles.world.pass(2 * HOUR);
    await collected();
    expect(bytes()).toBe(2);
    // Another account that names it has it fetched again.
    await tiles.stores('bob', pageWith(DRAIN));
    expect([tiles.asked(DRAIN), await tiles.statuses(DRAIN)]).toEqual([2, [200]]);
  });

  it('is seen by the server as soon as the command did it, long before the next round', async () => {
    await start({ every: { suspensions: 50 } });
    await tiles.world.pass(1);
    await tiles.world.admin('suspend', 'mallory');
    await waitFor(async () => (await tiles.statuses(DRAIN))[0] === 404);
    expect(await tiles.statuses(MORE, SHARED, CHART)).toEqual([404, 200, 200]);
  });

  it('has nothing fetched any more, not even what waited for its turn; whoever else names that gets it', async () => {
    const many = numbered('slow', 8);
    tiles = await TileLibraries.start(['mallory', 'bob']);
    let letGo = () => {};
    const held = new Promise<void>((resolve) => (letGo = resolve));
    tiles.have(many, (_, res) => void held.then(() => res.writeHead(200).end('export {};')));
    await tiles.uploads('mallory', pageWith(...many));
    // Four are fetched at once, the others wait.
    await waitFor(() => tiles.requests.length === 4);
    await tiles.world.admin('suspend', 'mallory');
    letGo();
    await tiles.world.settled();
    expect(tiles.requests).toHaveLength(4);
    const left = many.filter((script) => tiles.asked(script) === 0);
    expect(tiles.noted()).toEqual(Object.fromEntries(many.filter((script) => !left.includes(script)).map((script) => [script, 'kept'])));
    await collected();
    expect(tiles.requests).toHaveLength(4);
    await tiles.stores('bob', pageWith(...left));
    expect(await tiles.statuses(...left)).toEqual([200, 200, 200, 200]);
  });
});

describe('a script that the operator blocks', () => {
  const start = async () => {
    tiles = await TileLibraries.start();
    await tiles.stores('alice', pageWith(CHART, MODULE));
  };

  it('goes at once and is fetched for nobody; its tiles are told, and unblocked it is fetched again', async () => {
    await start();
    expect(bytes()).toBe(3);
    const said = await tiles.world.tryAdmin('mirror', 'block', CHART);
    expect([said.code, said.err.join(' ')]).toEqual([0, expect.stringContaining('its bytes are removed')]);
    await tiles.world.admin('mirror', 'block', PART);
    expect([bytes(), await tiles.statuses(CHART, PART, MODULE)]).toEqual([1, [404, 404, 200]]);
    await tiles.stores('bob', pageWith(CHART));
    await collected();
    expect([tiles.asked(CHART), tiles.asked(PART), tiles.noted()]).toEqual([1, 1, { [CHART]: 'blocked', [PART]: 'blocked', [MODULE]: 'kept' }]);
    expect(await tiles.missing('alice')).toEqual([
      { level: 'error', code: 'blocked', message: `${at(CHART)} was taken down by this server's operator, so the tile is shown without it` },
      { level: 'error', code: 'part_blocked', message: `${PART}, which ${at(MODULE)} loads, was taken down by this server's operator` },
    ]);
    expect(await tiles.world.admin('mirror', 'list')).toContain(`Blocked (2):\n  ${CHART}\n  ${PART}`);

    await tiles.world.admin('mirror', 'unblock', CHART);
    await tiles.board('alice');
    expect([tiles.asked(CHART), await tiles.statuses(CHART)]).toEqual([2, [200]]);
  });

  it('is a path of a host, blocked before if it is to be unblocked', async () => {
    await start();
    for (const refused of [['block', '/w/alice/todo/'], ['block'], ['unblock', CHART], ['remove', CHART]]) expect((await tiles.world.tryAdmin('mirror', ...refused)).code, refused.join(' ')).toBeGreaterThan(0);
    expect(tiles.noted()).toEqual({ [CHART]: 'kept', [MODULE]: 'kept', [PART]: 'kept' });
  });

  it('is blocked under every path that has its bytes, also under one that is fetched later', async () => {
    const DRAIN = '/gh/mallory/drainer@1.0.0/drain.js';
    const [again, later] = ['/gh/Mallory/drainer@1.0.0/drain.js', '/gh/MALLORY/drainer@1.0.0/drain.js'];
    tiles = await TileLibraries.start();
    tiles.have([DRAIN, again, later], 'stealEverything();');
    await tiles.stores('alice', pageWith(DRAIN, again));
    const said = await tiles.world.tryAdmin('mirror', 'block', DRAIN);
    expect([said.code, said.err.join(' '), bytes()]).toEqual([0, expect.stringContaining(`Blocked with it, for having the same bytes: ${again}.`), 0]);
    await tiles.stores('alice', pageWith(later));
    expect([tiles.asked(later), bytes(), await tiles.statuses(DRAIN, again, later)]).toEqual([1, 0, [404, 404, 404]]);
    expect((await tiles.missing('alice')).map(({ code }) => code)).toEqual(['blocked']);
    // Unblocked by one path, all are.
    const lifted = await tiles.world.tryAdmin('mirror', 'unblock', again);
    expect([lifted.code, [DRAIN, again, later].every((script) => lifted.err.join(' ').includes(script))]).toEqual([0, true]);
    await tiles.board('alice');
    expect(await tiles.statuses(later)).toEqual([200]);
  });
});
