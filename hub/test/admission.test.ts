// Who may see somebody else's tile, and what they may do with it (src/sharing.ts): asked for one
// visitor (admission) and for many at once (admittedAmong), which must say the same of everybody, and
// both what the test's own words of the rule say (expected). Every kind of account looks: a stranger, one
// that is suspended, one that is being deleted, a page account, the owner, a number nobody has. And who
// hears of a change to a tile, which is asked of that check.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openHubDb } from '../src/accounts.ts';
import { audienceViewers } from '../src/shares.ts';
import { ANONYMOUS, asUser, SharingStore, type Visitor } from '../src/sharing.ts';
import type { ShareAccess } from '../src/shared/types.ts';
import type { Database } from '../src/sqlite-db.ts';
import { boardFiles, idFor, removeTempDirs } from './helpers.ts';
import { askedOnPurpose } from './numbers-only.ts';
import { createWorld, type World } from './world.ts';

const [ann, ben, cleo, suspended, leaving, olga, band, me] = ['ann', 'ben', 'cleo', 'suspended', 'leaving', 'olga', 'band', 'me'].map((handle) => idFor(handle)) as [string, string, string, string, string, string, string, string];

const PEOPLE = ['ann', 'ben', 'cleo', 'suspended', 'leaving'];
/** Everybody who may be asked about; `band` is a page account, `me` an account older than the reserved handles. */
const ACCOUNTS = [ann, ben, cleo, suspended, leaving, olga, band, me];
const NO_NUMBERS = ['ann', '@ann', "' OR 1 --"];
askedOnPurpose(...NO_NUMBERS);
const ASKED = [...ACCOUNTS, idFor('nobody-here'), '0', '', ...NO_NUMBERS];
/** Who shares: a person with a page, and one whose handle can have none. */
const OWNERS = [olga, me];
const TILES = ['todo', 'notes'];

let world: World;
let sharing: SharingStore;
/** The same database, as a server that has no pages reads it (PAGES). */
let pageless: SharingStore;
let opened: Database[];
let pagesOn: boolean;
const server = () => world.hub.context.server!;

/** What the test shared, in its own words: what `expected` reads, and nothing else. */
interface Shared {
  persons: Map<string, ShareAccess>;
  lists: { id: string; members: Set<string>; access: ShareAccess }[];
  everyone: ShareAccess | null;
  page: boolean;
}

function expected(visitor: Visitor, owner: string, shared: Shared, ownerPage: boolean): { via: string[]; access: ShareAccess; named: boolean } | null {
  const person = visitor.kind === 'user' ? visitor.id : null;
  if (person === owner) return null;
  const exists = person !== null && ACCOUNTS.includes(person);
  const own = person === null ? undefined : shared.persons.get(person);
  const lists = shared.lists.filter((list) => (visitor.kind === 'stand-in' ? visitor.lists.includes(list.id) : person !== null && list.members.has(person)));
  const everyone = (exists || visitor.kind === 'stand-in') && shared.everyone !== null;
  // A handle the shell needs for itself has no page, whatever its settings say.
  const page = shared.page && ownerPage && pagesOn && owner !== me;
  const via = [...(own ? ['person'] : []), ...(lists.length > 0 ? ['list'] : []), ...(everyone ? ['instance'] : []), ...(page ? ['page'] : [])];
  if (via.length === 0) return null;
  const edit = own === 'edit' || lists.some((list) => list.access === 'edit') || (everyone && shared.everyone === 'edit');
  return { via, access: exists && edit ? 'edit' : 'view', named: Boolean(own) || lists.length > 0 || everyone };
}

/** Asks both forms of everybody, and compares them with each other and with the test's own rule. */
function check(owner: string, tile: string, shared: Shared, ownerPage: boolean, where: string): void {
  const asked = pagesOn ? sharing : pageless;
  const among = asked.admittedAmong(owner, tile, ASKED);
  for (const id of ASKED) {
    const one = asked.admission(asUser(id), owner, tile);
    expect(one, `${where}: "${id}" and @${owner}/${tile}`).toEqual(expected(asUser(id), owner, shared, ownerPage));
    expect(among.get(id) ?? null, `${where}: "${id}" among many and @${owner}/${tile}`).toEqual(one);
  }
  // Nobody comes back who was not asked about, and nobody twice.
  expect([...among.keys()].every((id) => ASKED.includes(id))).toBe(true);
  // Whoever is admitted together is admitted alone as well.
  for (const id of ASKED) expect([...asked.admittedAmong(owner, tile, [id])], where).toEqual(among.has(id) ? [[id, among.get(id)]] : []);
  const ids = shared.lists.map((list) => list.id);
  for (const visitor of [ANONYMOUS, ...[[], ids, ids.slice(0, 1), ['AAAAAAAAAAAAAAAA']].map((lists): Visitor => ({ kind: 'stand-in', lists }))]) {
    expect(asked.admission(visitor, owner, tile), `${where}: ${JSON.stringify(visitor)} and @${owner}/${tile}`).toEqual(expected(visitor, owner, shared, ownerPage));
  }
}

const nothing = (): Shared => ({ persons: new Map(), lists: [], everyone: null, page: false });

/** Makes the hub's shares of a tile what `shared` says, from whatever they were. */
function share(owner: string, tile: string, shared: Shared): void {
  for (const { id } of sharing.audience(owner, tile).persons) sharing.stopPerson(owner, tile, id);
  for (const [id, access] of shared.persons) expect(sharing.sharePerson(owner, tile, id, access)).toBe('done');
  expect(sharing.setAudience(owner, tile, shared.lists.map(({ id, access }) => ({ id, access })), shared.everyone, shared.page)).toBe('done');
}

function newList(owner: string, name: string, ...members: string[]): { id: string; members: Set<string> } {
  const made = sharing.createList(owner, name);
  if (!made.ok) throw new Error(`no list "${name}"`);
  for (const member of members) expect(sharing.addMember(owner, made.list.id, member)).toBe('done');
  return { id: made.list.id, members: new Set(members) };
}

const setPage = (owner: string, enabled: boolean) => server().pages.set(owner, { enabled, about: '', indexing: false, background: false, listed: false });

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0 });
  for (const handle of [...PEOPLE, 'olga']) world.addUser(handle);
  const { accounts, db } = server();
  expect(accounts.createPageAccount('band', 'The Band', cleo, 5).ok).toBe(true);
  db.prepare("INSERT INTO users (id, handle, name, password, created_at) VALUES (?, 'me', 'Me', 'none', '2026-01-01T00:00:00.000Z')").run(me);
  accounts.setSuspended(suspended, true);
  expect(accounts.beginDeletion(leaving, { by: 'person', pageAccounts: 'all' }).ok).toBe(true);
  opened = [true, false].map((pages) => openHubDb(world.dataDir, { pages }));
  [sharing, pageless] = opened.map((db) => new SharingStore(db)) as [SharingStore, SharingStore];
});
afterEach(async () => {
  for (const db of opened) db.close();
  await world.close();
});
afterAll(removeTempDirs);

describe('the access check, for one and for many', () => {
  it('says the same of every kind of visitor, for every way a tile is shared', () => {
    const family = newList(olga, 'Family', ann, ben, band);
    const choir = newList(olga, 'Choir', ben, suspended, leaving, me);
    const ways: Record<string, Partial<Shared>> = {
      nothing: {},
      person: { persons: new Map([[ann, 'view'], [band, 'edit'], [suspended, 'edit'], [leaving, 'view']]) },
      list: { lists: [{ ...family, access: 'view' }] },
      'two lists, one to edit': { lists: [{ ...family, access: 'view' }, { ...choir, access: 'edit' }] },
      'an empty list': { lists: [{ ...newList(olga, 'Nobody yet'), access: 'edit' }] },
      'everyone to see': { everyone: 'view' },
      'everyone to edit': { everyone: 'edit' },
      page: { page: true },
      'a list, everyone and the page': { lists: [{ ...choir, access: 'edit' }], everyone: 'view', page: true },
      'a person to see, everyone to edit': { persons: new Map([[cleo, 'view']]), everyone: 'edit', page: true },
    };
    for (const [name, way] of Object.entries(ways)) {
      const shared = { ...nothing(), ...way };
      share(olga, 'todo', shared);
      for (const page of [true, false]) {
        setPage(olga, page);
        for (pagesOn of [true, false]) check(olga, 'todo', shared, page, `${name}, page ${page}, PAGES ${pagesOn}`);
      }
      // What one tile is shared with says nothing of another one, nor of another account's of the same name.
      check(olga, 'notes', nothing(), false, name);
      check(me, 'todo', nothing(), false, name);
    }
  });

  it('says the same however the ways are mixed', () => {
    // A fixed seed: a mix that fails fails again.
    let seed = 20261223;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const oneOf = <T>(all: readonly T[]): T => all[Math.floor(random() * all.length)]!;
    const some = <T>(all: readonly T[], share: number): T[] => all.filter(() => random() < share);
    const access = (): ShareAccess => oneOf(['view', 'edit']);
    const now = new Map<string, Shared>();
    const lists = new Map<string, { id: string; members: Set<string> }[]>();
    for (const owner of OWNERS) {
      lists.set(owner, ['One', 'Two', 'Three'].map((name) => newList(owner, name)));
      for (const tile of TILES) now.set(`${owner}/${tile}`, nothing());
    }
    const pages = new Map(OWNERS.map((owner) => [owner, false]));
    for (let round = 0; round < 250; round++) {
      const owner = oneOf(OWNERS);
      const others = ACCOUNTS.filter((id) => id !== owner);
      const list = oneOf(lists.get(owner)!);
      const member = oneOf(others);
      if (list.members.has(member)) {
        sharing.removeMember(owner, list.id, member);
        list.members.delete(member);
      } else if (sharing.addMember(owner, list.id, member) === 'done') list.members.add(member);
      const tile = oneOf(TILES);
      const shared: Shared = {
        persons: new Map(some(others, oneOf([0, 0.3])).map((id) => [id, access()])),
        lists: some(lists.get(owner)!, 0.4).map((one) => ({ ...one, access: access() })),
        everyone: oneOf([null, null, 'view', 'edit']),
        page: random() < 0.4,
      };
      pages.set(owner, random() < 0.7);
      setPage(owner, pages.get(owner)!);
      share(owner, tile, shared);
      pagesOn = random() < 0.8;
      now.set(`${owner}/${tile}`, shared);
      for (const [key, what] of now) {
        const [who, name] = key.split('/') as [string, string];
        check(who, name, what, pages.get(who)!, `round ${round}`);
      }
    }
  });
});

describe('who hears of a change', () => {
  it('is whoever the check admits to one of the tiles, once, and is not worked out for a tile that did not change', async () => {
    const files = boardFiles();
    const upload = async (changed: Record<string, string> = {}) => {
      const res = await world.api('PUT', '/api/workspace/snapshot/published', { token: 'olga', body: { commit: 'abc1234', files: { ...files, ...changed } } });
      expect(res.status, res.text).toBe(200);
    };
    await upload();
    const ctx = world.hub.context;
    const { sharing: hubs } = server();
    const family = newList(olga, 'Family', ann, ben);
    hubs.setAudience(olga, 'todo', [{ id: family.id, access: 'view' }], null);
    hubs.sharePerson(olga, 'notes', ann, 'edit');
    hubs.setAudience(olga, 'notes', [], 'view');
    // Shared with everyone, a tile is heard of by those who have the board open and those it is shared with by name.
    const bens = await world.shell('ben');
    const cleos = await world.shell('cleo');
    const olgas = await world.shell('olga');
    expect(audienceViewers(ctx, olga, 'todo').sort()).toEqual([ann, ben].sort());
    expect(audienceViewers(ctx, olga, 'notes').sort()).toEqual([ann, ben, cleo].sort());
    expect(audienceViewers(ctx, olga, 'todo', 'notes').sort()).toEqual([ann, ben, cleo].sort());
    expect(audienceViewers(ctx, olga)).toEqual([]);

    const asked: string[] = [];
    const among = hubs.admittedAmong.bind(hubs);
    hubs.admittedAmong = (owner, widget, users) => {
      asked.push(widget);
      return among(owner, widget, users);
    };
    await upload({ 'theme.json': JSON.stringify({ version: 1, mode: 'light' }) });
    expect(asked).toEqual([]);
    await upload({ 'widgets/notes/index.html': '<!doctype html><p>notes, again</p>' });
    expect(asked).toEqual(['notes']);
    for (const stream of [bens, cleos]) expect((await stream.waitFor((e) => e.event === 'shared-widget')).data).toMatchObject({ ref: '@olga/notes' });
    await olgas.waitFor((e) => e.event === 'board');
    expect(olgas.events.filter((e) => e.event === 'shared-widget')).toEqual([]);
  });
});
