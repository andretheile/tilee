// What others share with somebody: their list of it, the contents, who may change them, and the end of it.
// Every refusal reads like a tile that does not exist.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, boardOf, publish } from '../support/board.ts';
import { boardWith, refusalOf, Sharing } from '../support/shares.ts';
import type { BoardResponse } from '../support/types.ts';
import { closeWorlds, createWorld, type RequestInit, type World } from '../support/world.ts';

let world: World;
let sharing: Sharing;
beforeEach(async () => {
  world = await createWorld();
  sharing = new Sharing(world);
  await world.addUsers('alice', 'bob', 'carol');
  await publish(world, 'alice');
});
afterEach(closeWorlds);

/** Alice shares `todo` with her list "Family", on which Bob is. */
async function familyWithBob(): Promise<string> {
  const list = await sharing.list('alice', 'Family', 'bob');
  await sharing.share('alice', { lists: [list] });
  return list;
}
const boardOfBob = async (view = 'draft'): Promise<BoardResponse> => (await world.api('GET', `/api/board?view=${view}`, { as: 'bob' })).body;
const ways = async (as: string) => (await sharing.shownTo(as)).map(({ ref, via }) => [ref, via]);
const ALICE = { handle: 'alice', name: 'Alice Example' };

describe('what others share', () => {
  it('is listed for the person themself, with the ways it reaches them', async () => {
    const family = await familyWithBob();
    await sharing.share('alice', { lists: [family], everyone: 'view' }, 'notes');

    expect(await ways('bob')).toEqual([['@alice/notes', ['list', 'instance']], ['@alice/todo', ['list']]]);
    const todo = (await sharing.shownTo('bob'))[1]!;
    expect(todo).toMatchObject({ owner: ALICE, name: 'todo', manifest: { title: 'Todo' }, access: 'view' });
    expect(todo.url.startsWith(`${world.widgetOrigin}/s/`)).toBe(true);
    expect(todo.url.slice(world.widgetOrigin.length)).toMatch(/^\/s\/[A-Za-z0-9_-]{60,}\/$/);
    expect(todo.revision).toBe((await world.api<BoardResponse>('GET', '/api/board?view=published', { as: 'alice' })).body.widgets.todo?.revision);

    expect(await ways('carol')).toEqual([['@alice/notes', ['instance']]]);
    // An owner's tiles are not shared with the owner.
    expect(await ways('alice')).toEqual([]);
    // Naming somebody else in the address changes nothing.
    expect((await world.api('GET', '/api/shared?user=bob', { as: 'carol' })).body.widgets).toHaveLength(1);
    expect((await world.api('GET', '/api/shared')).status).toBe(401);
  });

  it('is listed for their workspace too, without addresses', async () => {
    await familyWithBob();
    const res = await world.api('GET', '/api/workspace/shared-with-me', { token: 'bob' });
    expect(res.body.widgets).toEqual([{ ref: '@alice/todo', owner: ALICE, name: 'todo', manifest: expect.objectContaining({ title: 'Todo' }), revision: expect.any(String), via: ['list'], access: 'view' }]);
    expect(res.text).not.toContain('url');
    expect((await world.api('GET', '/api/workspace/shared-with-me', { as: 'bob' })).status).toBe(403);
  });

  it('comes without what only its owner does with it, which may name accounts and keys', async () => {
    const OWNERS = {
      refresh: { command: './refresh.mjs --api-key sk-SECRET', every: '15m', secrets: ['EXAMPLE_EMAIL'] },
      connect: { command: './connect.py', title: 'Sign in to Example' },
      jobs: { import: { command: './import.mjs', title: 'Import your history' } },
      setup: [{ id: 'signin', title: 'Sign in to Example', does: 'connect' }, { id: 'history', title: 'Your history', does: 'job:import' }],
    };
    await publish(world, 'alice', boardFiles({ 'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo', description: 'Things', ...OWNERS }) }));
    await sharing.share('alice', { lists: [await sharing.list('alice', 'Family', 'bob')], page: true });
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    const link = await sharing.link('alice');
    await boardOf(world, 'bob', { 'board.json': boardWith('@alice/todo') });
    for (const [path, init] of [
      ['/api/shared', { as: 'bob' }],
      ['/api/workspace/shared-with-me', { token: 'bob' }],
      ['/api/board', { as: 'bob' }],
      ['/api/pages/alice', {}],
      [`/api/public/${link}`, {}],
    ] as const) {
      const { text } = await world.api('GET', path, init);
      expect(text, path).toContain('"description":"Things"');
      expect(text, path).not.toMatch(/sk-SECRET|EXAMPLE_EMAIL|"(refresh|connect|jobs|setup)":|Sign in to Example/);
    }
    const own = (await world.api<BoardResponse>('GET', '/api/board?view=published', { as: 'alice' })).body;
    expect([own.problems, own.widgets.todo!.manifest]).toEqual([[], expect.objectContaining({ connect: OWNERS.connect, setup: OWNERS.setup })]);
  });
});

describe('its contents', () => {
  it('are given to whoever may see the tile, and refused to all others in the same words, whatever the reason', async () => {
    const list = await familyWithBob();
    await sharing.put('alice', { items: ['milk'] });
    expect((await sharing.read('bob', 'alice/todo')).body).toEqual({ data: { items: ['milk'] }, updatedAt: expect.any(String), by: expect.anything() });

    // One that breaks after it was shared, and one that is on the draft only.
    await publish(world, 'alice', boardFiles({ 'widgets/later/index.html': '<p>x</p>', 'widgets/later/widget.json': '{"title":"L"}' }));
    await sharing.share('alice', { lists: [list] }, 'later');
    await boardOf(world, 'alice', boardFiles({ 'widgets/later/index.html': '<p>x</p>', 'widgets/later/widget.json': '{}' }), 'published');
    await boardOf(world, 'alice', { ...boardFiles(), 'widgets/draft-only/index.html': '<p>x</p>', 'widgets/draft-only/widget.json': '{"title":"D"}' });
    const none = await sharing.read('carol', 'alice/ghost');
    expect(none.status).toBe(404);
    expect(none.body.error.code).toBe('not_found');
    for (const [as, tile] of [
      ['carol', 'alice/todo'], // not on the list
      ['bob', 'alice/notes'], // not shared
      ['bob', 'alice/ghost'], // no such tile
      ['bob', 'nobody/todo'], // no such person
      ['bob', 'alice/draft-only'],
      ['bob', 'alice/later'],
      ['alice', 'alice/todo'], // her own
      ['bob', 'Alice/todo'], // no handle
      ['bob', 'alice/To-Do'], // no name of a tile
      ['bob', 'alice/%2E%2Fsecret'],
    ] as const) {
      expect(refusalOf(await sharing.read(as, tile)), `${as} reads ${tile}`).toEqual(refusalOf(none));
    }
  });

  it('are changed by nobody who may only look, on no way there', async () => {
    await familyWithBob();
    await sharing.put('alice', { items: ['milk'] });
    const before = (await sharing.read('bob', 'alice/todo')).body;
    await boardOf(world, 'bob', { 'board.json': '{"title":"Bob"}' }, 'published');

    const body = { items: ['hacked'] };
    for (const [method, path, init] of [
      ['PUT', '/api/shared/alice/todo/data', { as: 'bob', body }],
      ['POST', '/api/shared/alice/todo/data', { as: 'bob', body }],
      ['PATCH', '/api/shared/alice/todo/data', { as: 'bob', body }],
      ['DELETE', '/api/shared/alice/todo/data', { as: 'bob' }],
      ['PUT', '/api/shared/alice/todo', { as: 'bob', body: {} }],
      ['PUT', '/api/data/todo', { as: 'bob', body }],
      ['PUT', '/api/data/todo?user=alice', { as: 'bob', body }],
      ['PUT', '/api/data/@alice%2Ftodo', { as: 'bob', body }],
      ['PUT', '/api/data/%40alice%2Ftodo', { as: 'bob', body }],
      ['PUT', '/api/data/..%2F..%2Falice%2Ftodo', { as: 'bob', body }],
      ['PUT', '/api/data/todo', { token: 'bob', body }],
      ['PUT', '/api/data/todo', { token: 'bob', body, headers: { 'x-user': 'alice' } }],
    ] satisfies [string, string, RequestInit][]) {
      expect((await world.api(method, path, init)).status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
    }
    expect((await sharing.write('bob', 'alice/todo', {})).body).toMatchObject({ error: { code: 'read_only' } });
    expect((await sharing.read('bob', 'alice/todo')).body).toEqual(before);
    expect((await world.api('GET', '/api/data/todo', { as: 'alice' })).body).toEqual(before);
    // A tile of his own by the same name has contents of its own.
    await publish(world, 'bob');
    await sharing.put('bob', { items: ['bob'] });
    expect((await sharing.read('bob', 'alice/todo')).body).toEqual(before);
  });
});

describe('it ends at once', () => {
  const endings: Record<string, (list: string) => Promise<unknown>> = {
    'when its owner takes the person off the list': (list) => sharing.tryTakeOff('alice', list, 'bob'),
    'when the person leaves the list': (list) => sharing.tryTakeOff('bob', list, 'bob'),
    'when the list is deleted': (list) => world.api('DELETE', `/api/lists/${list}`, { as: 'alice' }),
    'when the owner shares it with nobody': () => sharing.share('alice', {}),
    'when the tile leaves the published board': () => {
      const { 'widgets/todo/index.html': _, 'widgets/todo/widget.json': __, ...files } = boardFiles();
      return boardOf(world, 'alice', files, 'published');
    },
  };
  it.each(Object.entries(endings))('%s', async (_, end) => {
    const list = await familyWithBob();
    await boardOf(world, 'bob', { 'board.json': boardWith('@alice/todo') });
    const heard = await sharing.page('bob');
    await sharing.put('alice', { n: 1 });
    expect(heard().map(({ event }) => event)).toEqual(['shared-data']);
    const { url } = (await sharing.shownTo('bob'))[0]!;
    expect((await world.widget(url)).status).toBe(200);
    expect((await boardOfBob()).widgets['@alice/todo']).toBeDefined();

    await end(list);
    expect(heard().map(({ event }) => event)).toContain('shared');
    await sharing.put('alice', { n: 2 }).catch(() => {});
    expect(heard()).toEqual([]);
    expect(refusalOf(await sharing.read('bob', 'alice/todo'))).toEqual(refusalOf(await sharing.read('carol', 'alice/ghost')));
    expect((await world.widget(url)).status).toBe(404);
    expect(await sharing.shownTo('bob')).toEqual([]);
    const board = await boardOfBob();
    expect(board.widgets['@alice/todo']).toBeUndefined();
    expect(board.problems).toContainEqual({ level: 'warning', file: 'board.json', message: '@alice/todo is not shared with you', messageSaid: { code: 'problem.not_shared', values: { ref: '@alice/todo' } } });
  });
});

describe('on the board of who it is shared with', () => {
  const said = (code: string, ref: string, message: string, more = {}) => ({ level: 'warning', file: 'board.json', message, messageSaid: { code, values: { ref, ...more } } });
  const notShared = (ref: string) => said('problem.not_shared', ref, `${ref} is not shared with you`);

  it('a tile that is shared is there, and of every other one the board says that it is not', async () => {
    await boardOf(world, 'bob', boardFiles(), 'published');
    const files = { ...boardFiles(), 'board.json': boardWith('@alice/todo', '@alice/notes', '@carol/todo', '@bob/todo', 'todo') };
    const before = await boardOf(world, 'bob', files);
    expect((await world.api('PUT', '/api/now', { as: 'bob', body: { entries: [{ widget: '@alice/todo', reason: 'Shopping today', until: '2099-01-01T00:00:00Z' }] } })).status).toBe(200);
    expect(Object.keys(before.widgets).sort()).toEqual(['notes', 'todo']);
    expect(before.board.pinned.map((pin) => 'widget' in pin && pin.widget)).toEqual(['@alice/todo', '@alice/notes', '@carol/todo', '@bob/todo', 'todo']);
    expect(before.problems.filter(({ file }) => file === 'board.json')).toEqual([
      notShared('@alice/todo'),
      notShared('@alice/notes'),
      notShared('@carol/todo'),
      said('problem.own_ref', '@bob/todo', '@bob/todo is your own widget: write "todo" instead', { name: 'todo' }),
    ]);

    await familyWithBob();
    const after = await boardOfBob();
    const shared = after.widgets['@alice/todo']!;
    expect(shared).toEqual({
      manifest: expect.objectContaining({ title: 'Todo' }),
      revision: expect.any(String),
      url: expect.stringMatching(/\/s\/[A-Za-z0-9_-]+\/$/),
      shared: { owner: ALICE, via: ['list'], access: 'view' },
      news: { on: true },
    });
    expect((await world.widget(shared.url)).status).toBe(200);
    expect(after.problems).not.toContainEqual(notShared('@alice/todo'));
    // The published board has none of the references pinned yet, and its Now is the same in both views.
    const published = await boardOfBob('published');
    expect(published.board.pinned).toHaveLength(1);
    expect(published.board.now.map(({ widget }) => widget)).toEqual(['@alice/todo']);
    expect(published.widgets['@alice/notes']).toBeUndefined();
    // Who builds the board hears of it in the check.
    expect((await world.api('GET', '/api/check', { token: 'bob' })).body.problems).toContainEqual(notShared('@carol/todo'));
    expect(Object.keys((await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body.widgets).sort()).toEqual(['notes', 'todo']);
  });

  it('a reference that is not one is an error, by its place', async () => {
    const { problems } = await boardOf(world, 'bob', { 'board.json': boardWith('@Alice/todo', '@alice', 'alice/todo', '@alice/todo/x', '@/todo') });
    for (const i of [0, 1, 2, 3, 4]) {
      expect(problems.some(({ level, message }) => level === 'error' && message.startsWith(`pinned[${i}].widget must be a widget name`)), String(i)).toBe(true);
    }
  });
});
