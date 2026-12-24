// With whom an owner shares their tiles: what they set, what is kept of it, and what ends it by itself.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, boardOf, publish } from '../support/board.ts';
import { Sharing, type To } from '../support/shares.ts';
import { closeWorlds, createWorld, idFor, type World } from '../support/world.ts';

let world: World;
let sharing: Sharing;
beforeEach(async () => {
  world = await createWorld();
  sharing = new Sharing(world);
  await world.addUsers('alice', 'bob', 'carol');
  await publish(world, 'alice');
});
afterEach(closeWorlds);

const code = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];
const view = (id: string, name: string) => ({ id, name, access: 'view' });
const changes = async () => (await sharing.log('alice')).map(({ change }) => change);
const without = (tile: string, ...parts: string[]) => {
  const files = boardFiles();
  for (const part of parts) delete files[`widgets/${tile}/${part}`];
  return files;
};
const linkWorks = async (token: string) => (await world.api('GET', `/api/public/${token}`)).status === 200;

describe('an audience', () => {
  it('needs the tile on the published board', async () => {
    const list = await sharing.list('alice', 'Family');
    await boardOf(world, 'alice', { ...boardFiles(), 'widgets/draft-only/index.html': '<p>x</p>', 'widgets/draft-only/widget.json': '{"title":"D"}' });
    const refused: [string, To][] = [['draft-only', { lists: [list] }], ['draft-only', { everyone: 'view' }], ['ghost', { everyone: 'view' }]];
    for (const [tile, to] of refused) expect(code(await sharing.tryShare('alice', to, tile)), tile).toEqual([409, 'not_published']);
    expect(code(await world.api('POST', '/api/shares/draft-only/public-link', { as: 'alice' }))).toEqual([409, 'not_published']);
    // Taking away what was never given is fine.
    expect((await sharing.tryShare('alice', {}, 'draft-only')).status).toBe(200);
    expect((await sharing.tryShare('alice', {}, 'Not-Valid')).status).toBe(400);
    expect(await sharing.audiences('alice')).toEqual({});
  });

  it('needs a tile that can be shown', async () => {
    await boardOf(world, 'alice', boardFiles({ 'widgets/broken/index.html': '<p>x</p>', 'widgets/broken/widget.json': '{}' }), 'published');
    expect(code(await sharing.tryShare('alice', { everyone: 'view' }, 'broken'))).toEqual([409, 'not_published']);
  });

  it('is set whole, and each change is in the log of the owner alone', async () => {
    const [family, friends] = [await sharing.list('alice', 'Family'), await sharing.list('alice', 'Friends')];
    expect(await sharing.share('alice', { lists: [family, friends, family] })).toEqual({ lists: [view(family, 'Family'), view(friends, 'Friends')], instance: false, public: null, page: false });
    await sharing.share('alice', { lists: [friends], everyone: 'view' });
    expect(await sharing.audiences('alice')).toEqual({ todo: { lists: [view(friends, 'Friends')], instance: 'view', public: null, page: false } });
    await sharing.share('alice', {});
    expect(await sharing.audiences('alice')).toEqual({});

    expect(await changes()).toEqual([
      'Stopped sharing with everyone on this server',
      'Stopped sharing with the list Friends',
      'Shared with everyone on this server',
      'Stopped sharing with the list Family',
      'Shared with the list Friends',
      'Shared with the list Family',
    ]);
    for (const { widget, at } of await sharing.log('alice')) expect([widget, Number.isNaN(Date.parse(at))]).toEqual(['todo', false]);
    expect(await sharing.log('bob')).toEqual([]);
  });

  it('has only lists of the owner; whatever else is asked changes nothing', async () => {
    const [family, bobs] = [await sharing.list('alice', 'Family'), await sharing.list('bob', 'Bob list')];
    await sharing.share('alice', { lists: [family] });
    for (const lists of [[bobs], [family, bobs], ['AAAAAAAAAAAAAAAA'], ['../../x']]) {
      expect(code(await sharing.tryShare('alice', { lists })), JSON.stringify(lists)).toEqual([404, 'unknown_list']);
    }
    for (const [body, place] of [
      [{ lists: 'nope', instance: false }, 'lists'],
      [{ lists: [] }, 'instance'],
      // A list by its id alone, and everyone without what they may do.
      [{ lists: [family], instance: false }, 'lists.0'],
      [{ lists: [], instance: true }, 'instance'],
    ] as const) {
      const res = await world.api('PUT', '/api/shares/todo', { as: 'alice', body });
      expect(code(res), JSON.stringify(body)).toEqual([400, 'invalid_body']);
      expect(res.body.error.message.startsWith(place), res.body.error.message).toBe(true);
    }
    expect((await sharing.audiences('alice')).todo?.lists).toEqual([view(family, 'Family')]);
  });

  it('is read by the workspace, by the names of the lists, and changed by its person only', async () => {
    const family = await sharing.list('alice', 'Family');
    await sharing.share('alice', { lists: [family], everyone: 'view' });
    await sharing.link('alice', 'notes');
    const read = await world.api('GET', '/api/workspace/shares', { token: 'alice' });
    expect(read.body).toEqual({
      widgets: {
        notes: { lists: [], instance: false, public: true, page: false, edit: [] },
        todo: { lists: ['Family'], instance: true, public: false, page: false, edit: [] },
      },
    });
    expect(read.text).not.toMatch(/\/p\//);

    const nobody = { lists: [], instance: false };
    for (const [method, path, body] of [
      ['GET', '/api/shares'],
      ['GET', '/api/shares/log'],
      ['PUT', '/api/shares/todo', nobody],
      ['PUT', '/api/shares/notes', { lists: [{ id: family, access: 'view' }], instance: 'view' }],
      ['POST', '/api/shares/todo/public-link'],
      ['DELETE', '/api/shares/notes/public-link'],
      ['PUT', '/api/shares/todo/people/bob', { access: 'view' }],
      ['DELETE', '/api/shares/todo/people/bob'],
      ['DELETE', `/api/lists/${family}`],
      ['GET', '/api/shared'],
      ['GET', '/api/shared/alice/todo/data'],
      ['DELETE', '/api/shared/bob'],
    ] as const) {
      expect(code(await world.api(method, path, { token: 'alice', body })), `${method} ${path}`).toEqual([403, 'token_not_allowed']);
    }
    // A cookie beside the token adds nothing.
    expect((await world.api('PUT', '/api/shares/todo', { token: 'alice', headers: { cookie: world.cookieOf('alice') }, body: nobody })).status).toBe(403);
    expect((await world.api('GET', '/api/workspace/shares', { token: 'alice' })).body).toEqual(read.body);
    // And what is the workspace's to read is not for a page.
    expect((await world.api('GET', '/api/workspace/shares', { as: 'alice' })).status).toBe(403);
  });
});

describe('several tiles at once', () => {
  const many = (body: unknown) => world.api('POST', '/api/shares', { as: 'alice', body });
  const all = { widgets: ['todo', 'notes'], lists: [], instance: false };

  it('get the lists besides what each has, all or none, and who may see them now gets one notice, with the name of their folder', async () => {
    const tiles = [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }, { widget: 'notes', x: 0, y: 3, w: 4, h: 3 }];
    await boardOf(world, 'alice', boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: [{ folder: 'family', groupTitle: 'Family', x: 0, y: 0, w: 3, h: 3, subTiles: tiles }] }) }), 'published');
    const [family, friends] = [await sharing.list('alice', 'Family', 'bob'), await sharing.list('alice', 'Friends')];
    await sharing.share('alice', { lists: [friends] }, 'notes');
    expect(code(await many(all))).toEqual([400, 'nobody']);
    expect(code(await many({ ...all, widgets: ['todo', 'ghost'], lists: [{ id: family, access: 'view' }] }))).toEqual([409, 'not_published']);
    expect((await many({ ...all, lists: [{ id: 'nope', access: 'view' }] })).status).toBe(404);
    expect(Object.keys(await sharing.audiences('alice'))).toEqual(['notes']);

    const { widgets } = (await many({ ...all, lists: [{ id: family, access: 'edit' }] })).body;
    const familyEdits = { id: family, name: 'Family', access: 'edit' };
    expect(widgets.todo.lists).toEqual([familyEdits]);
    expect(widgets.notes.lists).toHaveLength(2);
    expect(widgets.notes.lists).toEqual(expect.arrayContaining([view(friends, 'Friends'), familyEdits]));

    const notices = async () => (await world.api('GET', '/api/notices', { as: 'bob' })).body.notices.filter(({ kind }: { kind: string }) => kind.startsWith('share'));
    const told = [
      expect.objectContaining({
        kind: 'shares',
        owner: { handle: 'alice', name: 'Alice Example' },
        tiles: expect.arrayContaining([
          { ref: '@alice/todo', widget: 'todo', title: 'Todo' },
          { ref: '@alice/notes', widget: 'notes', title: 'Notes' },
        ]),
        folder: 'Family',
      }),
    ];
    expect(await notices()).toEqual(told);
    // On another list that shows him notes as well, Bob hears nothing new: it had reached him.
    await sharing.tryAdd('alice', friends, 'bob');
    expect(await notices()).toEqual(told);
  });

  it('get the same people, all or none', async () => {
    const people = (...persons: { handle: string; access: string }[]) => many({ ...all, persons });
    expect(code(await people({ handle: 'bob', access: 'view' }, { handle: 'nobody', access: 'view' }))).toEqual([404, 'unknown_user']);
    expect(await sharing.shownTo('bob')).toEqual([]);
    // Named twice, somebody may do what they were named with last.
    expect((await people({ handle: 'Bob', access: 'view' }, { handle: 'bob', access: 'edit' })).body.widgets.todo.persons).toEqual([{ handle: 'bob', name: 'Bob Example', access: 'edit' }]);
    expect((await sharing.shownTo('bob')).map(({ ref, access }) => [ref, access])).toEqual([['@alice/notes', 'edit'], ['@alice/todo', 'edit']]);
  });
});

describe('an audience ends by itself', () => {
  it('for a list that is deleted', async () => {
    const family = await sharing.list('alice', 'Family', 'bob');
    await sharing.share('alice', { lists: [family] });
    await sharing.share('alice', { lists: [family], everyone: 'view' }, 'notes');
    expect((await world.api('DELETE', `/api/lists/${family}`, { as: 'alice' })).status).toBe(200);
    expect(await sharing.audiences('alice')).toEqual({ notes: { lists: [], instance: 'view', public: null, page: false } });
    const deleted = { at: expect.any(String), change: 'Stopped sharing with the list Family: the list was deleted', changeSaid: { code: 'share.list_deleted', values: { list: 'Family' } } };
    expect((await sharing.log('alice')).slice(0, 2)).toEqual([{ ...deleted, widget: 'todo' }, { ...deleted, widget: 'notes' }]);
    expect((await sharing.shownTo('bob')).map(({ ref, via }) => [ref, via])).toEqual([['@alice/notes', ['instance']]]);
  });

  it('when the tile leaves the published board, and a new tile of that name inherits nothing', async () => {
    const family = await sharing.list('alice', 'Family', 'bob');
    await sharing.share('alice', { lists: [family], everyone: 'view' });
    await sharing.give('alice', 'carol');
    await sharing.share('alice', { lists: [family] }, 'notes');
    const link = await sharing.link('alice');

    // The draft loses it: what others see is the published board.
    await boardOf(world, 'alice', without('todo', 'index.html', 'widget.json'));
    expect((await sharing.read('bob', 'alice/todo')).status).toBe(200);

    await boardOf(world, 'alice', without('todo', 'index.html', 'widget.json'), 'published');
    expect(Object.keys(await sharing.audiences('alice'))).toEqual(['notes']);
    expect((await sharing.log('alice'))[0]).toEqual({
      at: expect.any(String),
      widget: 'todo',
      change: 'Stopped sharing: the tile is no longer in the published board, or cannot be shown there',
      changeSaid: { code: 'share.unpublished' },
    });
    expect(await linkWorks(link)).toBe(false);

    await publish(world, 'alice');
    expect(Object.keys(await sharing.audiences('alice'))).toEqual(['notes']);
    for (const person of ['bob', 'carol']) expect((await sharing.read(person, 'alice/todo')).status, person).toBe(404);
    expect(await linkWorks(link)).toBe(false);
  });

  it('when a commit breaks the tile, so that another one of that name later is shown to nobody', async () => {
    const family = await sharing.list('alice', 'Family', 'bob');
    await sharing.share('alice', { lists: [family] });
    const link = await sharing.link('alice');
    // The commit keeps widget.json and drops the document.
    await boardOf(world, 'alice', without('todo', 'index.html'), 'published');
    expect(await sharing.audiences('alice')).toEqual({});
    await publish(world, 'alice', boardFiles({ 'widgets/todo/index.html': '<p>diary</p>', 'widgets/todo/widget.json': '{"title":"Diary"}' }));
    expect(await sharing.shownTo('bob')).toEqual([]);
    expect((await sharing.read('bob', 'alice/todo')).status).toBe(404);
    expect(await linkWorks(link)).toBe(false);
    // Sharing it again is the owner's to decide.
    await sharing.share('alice', { lists: [family] });
    expect((await sharing.shownTo('bob')).map(({ manifest }) => manifest.title)).toEqual(['Diary']);
  });
});

it('the log keeps the last 200 changes, the last one first', async () => {
  for (let i = 0; i < 101; i++) {
    await sharing.share('alice', { everyone: 'view' });
    await sharing.share('alice', {});
  }
  const log = await sharing.log('alice');
  expect(log).toHaveLength(200);
  expect(log[0]?.change).toBe('Stopped sharing with everyone on this server');
  expect(world.db.prepare('SELECT COUNT(*) AS n FROM share_log WHERE owner_id = ?').get(idFor('alice'))).toEqual({ n: 200 });
});
