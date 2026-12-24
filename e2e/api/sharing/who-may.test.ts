// Who may see somebody else's tile, and what they may do with it: every kind of visitor, for every way in
// which a tile is shared and for mixes of them, each time asked on all the ways there are to see a tile (the
// board, the list of what others share, its contents, the owner's page) and held against the rule as this
// file says it (`expected`).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { boardWith, Sharing } from '../support/shares.ts';
import type { BoardResponse, PageResponse, ShareAccess } from '../support/types.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

/** Who looks: somebody signed in, nobody, or the owner as one of the lists would, or as somebody on none. */
type Visitor = { person: string } | 'anybody' | { lists: string[] };

/** With whom a tile is shared, in this file's own words: what `expected` reads, and nothing else. */
interface Shared {
  people: Record<string, ShareAccess>;
  lists: { id: string; access: ShareAccess }[];
  everyone: ShareAccess | null;
  page: boolean;
}

/** `band` is a page account; Dora acts for it. */
const PEOPLE = ['ann', 'ben', 'cleo', 'band'];
/** Whose session is on this account. */
const actor = (person: string): string => (person === 'band' ? 'dora' : person);

let world: World;
let sharing: Sharing;
/** The people on each list, by its id. */
let members: Map<string, Set<string>>;
let pageOn: boolean;

beforeEach(async () => {
  world = await createWorld({ at: '2026-11-25T12:00:00Z' });
  sharing = new Sharing(world);
  await world.addUsers('olga', 'ann', 'ben', 'cleo', 'dora');
  expect((await world.api('POST', '/api/page-accounts', { as: 'dora', body: { handle: 'band', name: 'The Band' } })).status).toBe(201);
  expect((await world.api('POST', '/api/session/act-as', { as: 'dora', body: { handle: 'band' } })).status).toBe(200);
  members = new Map();
  pageOn = false;
});
afterEach(closeWorlds);

function expected(visitor: Visitor, shared: Shared, atPage: boolean): { via: string[]; access: ShareAccess; named: boolean } | null {
  const person = typeof visitor === 'object' && 'person' in visitor ? visitor.person : null;
  const signedIn = visitor !== 'anybody';
  const own = person ? shared.people[person] : undefined;
  const lists = shared.lists.filter(({ id }) => (person ? members.get(id)!.has(person) : signedIn && (visitor as { lists: string[] }).lists.includes(id)));
  const everyone = signedIn ? shared.everyone : null;
  const via = [...(own ? ['person'] : []), ...(lists.length > 0 ? ['list'] : []), ...(everyone ? ['instance'] : []), ...(shared.page && atPage ? ['page'] : [])];
  if (via.length === 0) return null;
  const edits = [own, everyone, ...lists.map(({ access }) => access)].includes('edit');
  // By the page alone, nobody learns who changed the tile last.
  return { via, access: person && edits ? 'edit' : 'view', named: via.some((way) => way !== 'page') };
}

const nothing = (): Shared => ({ people: {}, lists: [], everyone: null, page: false });
const newList = async (name: string, ...people: string[]): Promise<string> => {
  const id = await sharing.list('olga', name, ...people);
  members.set(id, new Set(people));
  return id;
};
const setPage = async (enabled: boolean): Promise<void> => {
  expect((await world.api('PUT', '/api/me/page', { as: 'olga', body: { enabled } })).status).toBe(200);
  pageOn = enabled;
};

/** Olga shares the tile as `shared` says, whatever it was shared with before. */
async function share(tile: string, { people, lists, everyone, page }: Shared): Promise<void> {
  for (const { handle } of (await sharing.audiences('olga'))[tile]?.persons ?? []) if (!people[handle]) await sharing.stop('olga', handle, tile);
  for (const [person, access] of Object.entries(people)) await sharing.give('olga', person, access, tile);
  await sharing.share('olga', { lists: lists.map(({ id, access }) => [id, access] as const), ...(everyone ? { everyone } : {}), page }, tile);
}

/** Tiles that are each shared their own way, on the board of Olga and as references on that of everybody else. */
async function board(tiles: string[]): Promise<void> {
  const files = Object.fromEntries(tiles.flatMap((tile) => [[`widgets/${tile}/index.html`, `<p>${tile}</p>`], [`widgets/${tile}/widget.json`, JSON.stringify({ version: 1, title: tile })]]));
  await publish(world, 'olga', { 'board.json': boardWith(...tiles), 'theme.json': '{"version":1}', ...files });
  for (const person of PEOPLE) await publish(world, person, { 'board.json': boardWith(...tiles.map((tile) => `@olga/${tile}`)) });
  for (const tile of tiles) await sharing.put('olga', { tile }, tile);
}

/** Asks everybody about every tile, on each way there is, and holds the answers against `expected`. */
async function check(all: Record<string, Shared>, where: string, pages = true): Promise<void> {
  const atPage = pageOn && pages;
  const rule = (visitor: Visitor) => Object.fromEntries(Object.entries(all).map(([tile, shared]) => [tile, expected(visitor, shared, atPage)]));
  for (const person of PEOPLE) {
    const may = rule({ person });
    const { widgets } = (await world.api<BoardResponse>('GET', '/api/board', { as: actor(person) })).body;
    const onBoard = Object.fromEntries(Object.keys(all).map((tile) => [tile, widgets[`@olga/${tile}`]?.shared]));
    for (const [tile, right] of Object.entries(may)) {
      expect(onBoard[tile] ?? null, `${where}: ${person} and ${tile}`).toEqual(right && { owner: { handle: 'olga', name: 'Olga Example' }, via: right.via, access: right.access });
      const read = await sharing.read(actor(person), `olga/${tile}`);
      expect(read.status, `${where}: ${person} reads ${tile}`).toBe(right ? 200 : 404);
      if (right) expect(read.body, `${where}: ${person} reads ${tile}`).toMatchObject({ data: { tile }, by: right.named ? { id: 'olga' } : null });
    }
    // What is only on her page is not shared with anybody in particular.
    const listed = (await sharing.shownTo(actor(person))).map(({ name, via, access }) => [name, { via, access }]);
    expect(Object.fromEntries(listed), `${where}: what others share with ${person}`).toEqual(
      Object.fromEntries(Object.entries(may).flatMap(([tile, right]) => (right?.named ? [[tile, { via: right.via, access: right.access }]] : []))),
    );
  }
  // Her page, as each of them and as the owner may look at it.
  const lists = [...members.keys()];
  const looks: [string, Visitor, { as?: string }][] = [
    ['', 'anybody', {}],
    ...PEOPLE.map((person): [string, Visitor, { as: string }] => ['', { person }, { as: actor(person) }]),
    ['?as=public', 'anybody', { as: 'olga' }],
    ['?as=signed-in', { lists: [] }, { as: 'olga' }],
    ...lists.map((id): [string, Visitor, { as: string }] => [`?as=list:${id}`, { lists: [id] }, { as: 'olga' }]),
  ];
  for (const [query, visitor, init] of looks) {
    const res = await world.api<PageResponse>('GET', `/api/pages/olga${query}`, init);
    const who = `${where}: the page for ${JSON.stringify(visitor)}`;
    expect(res.status, who).toBe(atPage ? 200 : 404);
    if (atPage) expect(Object.keys(res.body.widgets).sort(), who).toEqual(Object.entries(rule(visitor)).flatMap(([tile, right]) => (right ? [tile] : [])).sort());
  }
}

describe('who may see a tile', () => {
  it('is said the same everywhere, for every way it is shared and every kind of visitor', async () => {
    const family = await newList('Family', 'ann', 'ben', 'band');
    const choir = await newList('Choir', 'ben');
    const empty = await newList('Nobody yet');
    const ways: Record<string, Partial<Shared>> = {
      nothing: {},
      person: { people: { ann: 'view', band: 'edit' } },
      list: { lists: [{ id: family, access: 'view' }] },
      'two-lists': { lists: [{ id: family, access: 'view' }, { id: choir, access: 'edit' }] },
      'empty-list': { lists: [{ id: empty, access: 'edit' }] },
      'everyone-sees': { everyone: 'view' },
      'everyone-edits': { everyone: 'edit' },
      page: { page: true },
      'list-everyone-page': { lists: [{ id: choir, access: 'edit' }], everyone: 'view', page: true },
      'person-everyone-page': { people: { cleo: 'view' }, everyone: 'edit', page: true },
    };
    const all = Object.fromEntries(Object.entries(ways).map(([tile, way]) => [tile, { ...nothing(), ...way }]));
    await board(Object.keys(all));
    for (const [tile, shared] of Object.entries(all)) await share(tile, shared);
    await check(all, 'her page off');
    await setPage(true);
    await check(all, 'her page on');
    // A server that has no pages: what is on them stays, and is seen by nobody.
    await world.restart(undefined, { PAGES: 'off' });
    await check(all, 'no pages here', false);
    await world.restart(undefined, { PAGES: 'on' });
    await check(all, 'pages again');

    // What they may do is what the board said.
    await world.pass(60_000);
    for (const [tile, shared] of Object.entries(all)) {
      for (const person of PEOPLE) {
        const right = expected({ person }, shared, true);
        const answer = right?.access === 'edit' ? 200 : right ? 403 : 404;
        expect((await sharing.write(actor(person), `olga/${tile}`, { from: person })).status, `${person} changes ${tile}`).toBe(answer);
      }
    }
  });

  it('is said the same however the ways are mixed', async () => {
    // A fixed seed: a mix that fails fails again.
    let seed = 20261223;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const oneOf = <T>(these: readonly T[]): T => these[Math.floor(random() * these.length)]!;
    const some = <T>(these: readonly T[], share: number): T[] => these.filter(() => random() < share);
    const access = (): ShareAccess => oneOf(['view', 'edit']);
    const tiles = ['one', 'two', 'three', 'four', 'five'];
    const all: Record<string, Shared> = {};
    await board(tiles);
    const lists = [await newList('One'), await newList('Two'), await newList('Three')];
    for (let round = 0; round < 15; round++) {
      await world.pass(60_000);
      const list = oneOf(lists);
      const member = oneOf(PEOPLE);
      const there = members.get(list)!;
      if (there.delete(member)) await sharing.tryTakeOff('olga', list, member);
      else {
        there.add(member);
        expect((await sharing.tryAdd('olga', list, member)).status).toBe(200);
      }
      for (const tile of tiles) {
        all[tile] = {
          people: Object.fromEntries(some(PEOPLE, oneOf([0, 0.3])).map((person) => [person, access()])),
          lists: some(lists, 0.4).map((id) => ({ id, access: access() })),
          everyone: oneOf([null, null, 'view', 'edit']),
          page: random() < 0.4,
        };
        await share(tile, all[tile]);
      }
      await setPage(random() < 0.7);
      await check(all, `round ${round}`);
    }
  });
});

it('nobody who has no session is told of anything but a page', async () => {
  await board(['todo']);
  await share('todo', { ...nothing(), everyone: 'edit', page: true });
  await setPage(true);
  for (const path of ['/api/shared', '/api/shared/olga/todo/data', '/api/board']) expect((await world.api('GET', path)).status, path).toBe(401);
  expect((await world.api('GET', '/api/pages/olga/data/todo')).body).toMatchObject({ data: { tile: 'todo' }, by: null });
  // Somebody whose account is suspended or on its way out is not let in at all.
  await world.admin('suspend', 'ann');
  expect((await sharing.read('ann', 'olga/todo')).status).toBe(401);
});
