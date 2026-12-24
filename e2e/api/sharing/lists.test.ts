// Lists of people to share with: who makes and changes them, and what the people on one learn of it. A list
// of somebody else's answers in every way like one that does not exist.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { refusalOf, Sharing } from '../support/shares.ts';
import type { ListsResponse } from '../support/types.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
let sharing: Sharing;
beforeEach(async () => {
  world = await createWorld();
  sharing = new Sharing(world);
  await world.addUsers('alice', 'bob', 'carol');
});
afterEach(closeWorlds);

const make = (as: string, name: unknown) => world.api('POST', '/api/lists', { as, body: { name } });
const rename = (as: string, list: string, name: string) => world.api('PATCH', `/api/lists/${list}`, { as, body: { name } });
const remove = (as: string, list: string) => world.api('DELETE', `/api/lists/${list}`, { as });
const listsOf = async (as: string): Promise<ListsResponse> => (await world.api('GET', '/api/lists', { as })).body;
const code = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];

describe('lists', () => {
  it('are created, renamed and deleted, with ids that say nothing', async () => {
    const id = await sharing.list('alice', '  Family ');
    expect(id).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(await listsOf('alice')).toEqual({ owned: [{ id, name: 'Family', members: [] }], memberOf: [] });
    expect((await rename('alice', id, 'Close family')).body).toEqual({ id, name: 'Close family' });
    expect((await listsOf('alice')).owned[0]?.name).toBe('Close family');
    expect((await remove('alice', id)).status).toBe(200);
    expect((await listsOf('alice')).owned).toEqual([]);
    expect((await remove('alice', id)).status).toBe(404);
  });

  it('have names of 1 to 40 characters, of which an owner has each once, in any case', async () => {
    for (const name of ['', '   ', 'x'.repeat(41), 'tab\there', 42, null]) expect((await make('alice', name)).status, JSON.stringify(name)).toBe(400);
    await sharing.list('alice', 'x'.repeat(40));
    await sharing.list('alice', '🙂'.repeat(40));
    await sharing.list('alice', 'Family');
    expect(code(await make('alice', 'FAMILY'))).toEqual([409, 'list_name_taken']);
    // Somebody else may use the same name.
    await sharing.list('bob', 'Family');
    // Another list's name is refused for a renamed one; its own, written differently, is fine.
    const friends = await sharing.list('alice', 'Friends');
    expect(code(await rename('alice', friends, 'family'))).toEqual([409, 'list_name_taken']);
    expect((await rename('alice', friends, 'FRIENDS')).status).toBe(200);
    expect((await rename('alice', friends, '')).status).toBe(400);
  });

  it('are at most 20 for a person', async () => {
    for (let i = 0; i < 20; i++) await sharing.list('alice', `List ${i}`);
    expect(code(await make('alice', 'One more'))).toEqual([409, 'too_many_lists']);
    await sharing.list('bob', 'Mine');
  });

  it('have at most 50 people', async () => {
    const people = Array.from({ length: 51 }, (_, i) => `member${i}`);
    await world.addUsers(...people);
    const list = await sharing.list('carol', 'Everyone', ...people.slice(0, 50));
    expect(code(await sharing.tryAdd('carol', list, 'member50'))).toEqual([409, 'list_full']);
    // Somebody who is on it already is no addition.
    expect((await sharing.tryAdd('carol', list, 'member0')).status).toBe(200);
  });

  it('take people by their handle; one that nobody has and the owner are refused', async () => {
    const list = await sharing.list('alice', 'Family', 'BOB', 'bob');
    expect(code(await sharing.tryAdd('alice', list, 'nobody'))).toEqual([404, 'unknown_user']);
    expect((await sharing.tryAdd('alice', list, 'alice')).status).toBe(400);
    expect((await listsOf('alice')).owned[0]?.members).toEqual([{ handle: 'bob', name: 'Bob Example' }]);
    // However the handle is written, it takes somebody off as it put them on.
    expect((await sharing.tryAdd('alice', list, '@Carol')).status).toBe(200);
    expect((await sharing.tryTakeOff('alice', list, '@BOB')).status).toBe(200);
    expect((await listsOf('alice')).owned[0]?.members).toEqual([{ handle: 'carol', name: 'Carol Example' }]);
  });

  it('show their people and their name to the owner only; who is on one sees whose it is and what it shows them', async () => {
    const list = await sharing.list('alice', 'Family', 'bob', 'carol');
    const owner = { handle: 'alice', name: 'Alice Example' };
    const before = await world.api('GET', '/api/lists', { as: 'bob' });
    expect(before.body).toEqual({ owned: [], memberOf: [{ id: list, owner, tiles: [] }] });
    expect(before.text).not.toContain('carol');
    await publish(world, 'alice');
    await sharing.share('alice', { lists: [list] });
    const after = await world.api('GET', '/api/lists', { as: 'bob' });
    expect(after.body.memberOf).toEqual([{ id: list, owner, tiles: [{ ref: '@alice/todo', title: 'Todo' }] }]);
    expect(after.text).not.toContain('Family');
  });

  it('can be left by who is on them; the owner takes anybody off, and nobody else does', async () => {
    const list = await sharing.list('alice', 'Family', 'bob', 'carol');
    expect((await sharing.tryTakeOff('carol', list, 'bob')).status).toBe(404);
    expect((await sharing.tryTakeOff('bob', list, 'bob')).status).toBe(200);
    // Whoever has left is told what everybody is told who was never on it.
    expect((await sharing.tryTakeOff('bob', list, 'bob')).status).toBe(404);
    expect((await listsOf('bob')).memberOf).toEqual([]);
    expect((await sharing.tryTakeOff('alice', list, 'carol')).status).toBe(200);
    expect((await listsOf('alice')).owned[0]?.members).toEqual([]);
  });
});

it("somebody else's list is answered on every path like one that does not exist", async () => {
  const list = await sharing.list('alice', 'Family', 'carol');
  await publish(world, 'bob');
  const attempts: [string, (id: string) => string, ((id: string) => unknown)?][] = [
    ['PATCH', (id) => `/api/lists/${id}`, () => ({ name: 'Mine now' })],
    ['DELETE', (id) => `/api/lists/${id}`],
    ['PUT', (id) => `/api/lists/${id}/members/bob`],
    ['DELETE', (id) => `/api/lists/${id}/members/carol`],
    ['DELETE', (id) => `/api/lists/${id}/members/bob`],
    ['PUT', () => '/api/shares/todo', (id) => ({ lists: [{ id }], instance: false })],
  ];
  for (const [method, path, body] of attempts) {
    const [foreign, absent] = [await world.api(method, path(list), { as: 'bob', body: body?.(list) }), await world.api(method, path('AAAAAAAAAAAAAAAA'), { as: 'bob', body: body?.('AAAAAAAAAAAAAAAA') })];
    expect(foreign.status, `${method} ${path(list)}`).toBe(404);
    expect(refusalOf(foreign), `${method} ${path(list)}`).toEqual(refusalOf(absent));
  }
  expect((await listsOf('alice')).owned).toEqual([{ id: list, name: 'Family', members: [{ handle: 'carol', name: 'Carol Example' }] }]);
  expect(await sharing.audiences('bob')).toEqual({});
});

it('a workspace has no lists, and nobody without a session', async () => {
  const list = await sharing.list('alice', 'Family');
  for (const [method, path, body] of [
    ['GET', '/api/lists'],
    ['POST', '/api/lists', { name: 'x' }],
    ['PUT', `/api/lists/${list}/members/bob`],
    ['DELETE', `/api/lists/${list}`],
  ] as const) {
    expect(code(await world.api(method, path, { token: 'alice', body })), `${method} ${path}`).toEqual([403, 'token_not_allowed']);
  }
  expect((await world.api('GET', '/api/lists')).status).toBe(401);
});

describe('the name of a list', () => {
  it('reaches nobody on it, in no answer and no event, whatever is shared, renamed or ended', async () => {
    await publish(world, 'alice');
    const { events } = await world.shell('bob');
    const list = await sharing.list('alice', 'People I owe money', 'bob', 'carol');
    await sharing.share('alice', { lists: [[list, 'edit']] });
    await publish(world, 'bob', { 'board.json': '{"version":1,"title":"Bob","pinned":[{"widget":"@alice/todo","x":0,"y":0,"w":4,"h":3}]}' });
    const everything = async () => {
      const seen = [JSON.stringify(events), (await world.api('GET', '/api/workspace/shared-with-me', { token: 'bob' })).text];
      for (const path of ['/api/board', '/api/board?view=published', '/api/shared', '/api/lists', '/api/notices', '/api/shares', '/api/shared/alice/todo/data']) seen.push((await world.api('GET', path, { as: 'bob' })).text);
      return seen.join('\n');
    };
    expect(await everything()).toContain('@alice/todo');
    expect(await everything()).not.toContain('owe money');
    expect((await rename('alice', list, 'People who owe money')).status).toBe(200);
    expect(await everything()).not.toContain('owe money');
    expect((await remove('alice', list)).status).toBe(200);
    expect(await everything()).not.toContain('owe money');
  });

  it('changes for its owner alone: nobody on it hears of that', async () => {
    await publish(world, 'alice');
    const list = await sharing.list('alice', 'Family', 'bob');
    await sharing.share('alice', { lists: [list] });
    const [alice, bob] = [await sharing.page('alice'), await sharing.page('bob')];
    await rename('alice', list, 'Family and friends');
    expect(alice().map(({ event }) => event)).toEqual(['shares']);
    expect(bob()).toEqual([]);
    expect((await sharing.shownTo('bob')).map(({ via }) => via)).toEqual([['list']]);
  });
});
