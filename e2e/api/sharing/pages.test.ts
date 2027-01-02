// The page of a handle, from the side of who comes to it: a stranger sees the tiles on it and nothing else,
// on no path; somebody who is on a list sees more, and loses it at once; a page that is switched off is gone
// at once, and answers like the page of a handle that nobody has.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, boardOf, publish } from '../support/board.ts';
import { createPageWorld, filesOfAlice, OTHERS, SAID, tilesOf, wholeOf, type PageWorld } from '../support/page-world.ts';
import { boardWith } from '../support/shares.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, idFor, type World } from '../support/world.ts';

let pages: PageWorld;
let world: World;
beforeEach(async () => {
  pages = await createPageWorld();
  world = pages.world;
});
afterEach(closeWorlds);

const code = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];
const get = async (path: string, as?: string) => wholeOf(await world.api('GET', path, { as }));
const todoAt = async (as?: string) => (await pages.at('alice', as)).body.widgets.todo!.url;

describe('"on my page"', () => {
  it('is one of the ways a tile is shared: in the log, and told to the workspace', async () => {
    const shares = await pages.audiences('alice');
    expect(shares.todo).toEqual({ lists: [], instance: false, public: null, page: true });
    expect(shares.notes?.page).toBe(false);
    expect((await pages.log('alice')).find(({ widget }) => widget === 'todo')?.change).toBe('Added to your page');
    expect((await world.api('GET', '/api/workspace/shares', { token: 'alice' })).body.widgets.todo).toEqual({ lists: [], instance: false, public: false, page: true, edit: [] });
    // Left out it stays as it is.
    expect(await pages.share('alice', { lists: [pages.family] })).toMatchObject({ page: true, lists: [{ id: pages.family }] });
    expect(await pages.share('alice', { page: false })).toMatchObject({ page: false, lists: [] });
    expect((await pages.log('alice'))[0]).toMatchObject({ widget: 'todo', change: 'Removed from your page' });
  });

  it('is said by the person, for a tile that is published', async () => {
    const body = { lists: [], instance: false, page: true };
    expect((await world.api('PUT', '/api/shares/secret', { token: 'alice', body })).status).toBe(403);
    await boardOf(world, 'alice', filesOfAlice({}, { 'widgets/fresh/index.html': '<p>new</p>', 'widgets/fresh/widget.json': '{"version":1,"title":"Fresh"}' }));
    expect(code(await pages.tryShare('alice', { page: true }, 'fresh'))).toEqual([409, 'not_published']);
    // Bob names a tile of his own, and has none of that name.
    expect(code(await pages.tryShare('bob', { page: true }, 'secret'))).toEqual([409, 'not_published']);
  });

  it('ends when the tile leaves the published board', async () => {
    const { 'widgets/todo/index.html': _, ...files } = filesOfAlice();
    await boardOf(world, 'alice', files, 'published');
    expect((await pages.audiences('alice')).todo).toBeUndefined();
    await publish(world, 'alice', filesOfAlice());
    expect(tilesOf(await pages.at('alice'))).toEqual([]);
  });
});

describe('a stranger', () => {
  it('sees the tiles on the page, with whose it is and its look, and nothing else of the board', async () => {
    const res = await pages.at('alice');
    expect(res.status).toBe(200);
    expect(tilesOf(res)).toEqual(['todo']);
    expect(res.body.owner).toEqual({ handle: 'alice', name: 'Alice Example', about: 'Things I share', kind: 'person' });
    expect(res.body.viewer).toEqual({ kind: 'anonymous' });
    expect(res.body.theme.mode).toBe('dark');
    // In the order of the board, without the hidden ones and moved up.
    expect(res.body.layout).toEqual([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }]);
    const { url } = res.body.widgets.todo!;
    expect(url).toMatch(/\/v\/[A-Za-z0-9_-]+\/$/);
    // What is sealed in an address may spell any short word by chance.
    expect(res.text.replace(url, '')).not.toMatch(/secret|notes|clock|Alice board|refresh|bob/);
  });

  it('reads nothing else by way of the page, nor by any other', async () => {
    expect((await pages.tile('todo')).body).toEqual({ data: { text: SAID.todo }, updatedAt: expect.any(String), by: null });
    const refusal = wholeOf(await pages.tile('ghost'));
    expect(refusal.status).toBe(404);
    for (const name of OTHERS) expect(wholeOf(await pages.tile(name)), name).toEqual(refusal);
    for (const path of ['/api/shared/alice/notes/data', '/api/shared/alice/todo/data', '/api/data/todo', '/api/board', '/api/shared', '/api/shares']) expect((await get(path)).status, path).toBe(401);
  });

  it('opens a document on the page at its own address, and none at an address of another kind or person', async () => {
    const todo = await todoAt();
    expect((await world.widget(todo)).status).toBe(200);
    const sealed = (url: string) => new URL(url).pathname.split('/')[2]!;
    // Bob has an address for the notes, on the page and among what others share with him.
    const notes = (await pages.at('alice', 'bob')).body.widgets.notes!.url;
    const shared = (await pages.shownTo('bob')).find(({ ref }) => ref === '@alice/notes')!.url;
    for (const wrong of [todo.replace(/\/v\/.{8}/, '/v/AAAAAAAA'), `/v/${sealed(shared)}/`, `/s/${sealed(notes)}/`, `/p/${sealed(todo)}/`]) expect((await world.widget(wrong)).status, wrong).toBe(403);
    // His own stops with his right.
    expect((await world.widget(notes)).status).toBe(200);
    await pages.tryTakeOff('alice', pages.family, 'bob');
    expect((await world.widget(notes)).status).toBe(404);
  });

  it('hears of the tiles on the page, and nothing of any other', async () => {
    const page = await pages.open();
    for (const name of OTHERS) await pages.says(name, 'changed');
    await pages.share('alice', { lists: [pages.family] }, 'notes');
    const { updatedAt } = await pages.says('todo', 'last');
    expect(page.events).toEqual([{ event: 'data', data: { name: 'todo', data: { text: 'last' }, updatedAt, by: null } }]);
  });

  it('never sees what somebody else shares with the owner, wherever the owner puts it', async () => {
    const page = { pinned: [{ widget: '@bob/shared', x: 0, y: 0, w: 4, h: 2 }, { widget: 'todo', x: 4, y: 0, w: 4, h: 3 }] };
    await publish(world, 'alice', filesOfAlice({ page }));
    const { problems } = (await world.api('GET', '/api/board', { as: 'alice' })).body;
    expect(problems.map(({ message }: { message: string }) => message).join('\n')).toMatch(/page\.pinned\[0\]\.widget: "@bob\/shared" is someone else's widget/);
    const seen = await pages.at('alice', 'carol');
    expect(tilesOf(seen)).toEqual(['clock', 'todo']);
    expect(seen.text).not.toContain('@bob');
  });

  it('cannot tell a handle without a page from one that nobody has', async () => {
    await pages.set('carol', { enabled: false, about: 'not public' });
    const unknown = await get('/api/pages/nobody');
    expect(unknown.status).toBe(404);
    for (const handle of ['bob', 'carol', 'Bad!']) expect(await get(`/api/pages/${handle}`), handle).toEqual(unknown);
    for (const more of ['data/todo', 'events']) expect(await get(`/api/pages/bob/${more}`), more).toEqual(await get(`/api/pages/nobody/${more}`));
    // Nor can anybody signed in, the owner of the page included, to whom the page says it itself.
    for (const handle of ['bob', 'carol']) expect(await get(`/api/pages/${handle}`, 'carol'), handle).toEqual(unknown);
    expect(await get('/api/pages/carol/events', 'carol')).toEqual(await get('/api/pages/nobody/events'));
    // The address that people type is the same page with the same headers either way.
    const typed = async (path: string) => {
      const { status, headers } = await world.request('GET', path);
      return [status, headers.get('content-security-policy'), headers.get('x-robots-tag')];
    };
    expect(await typed('/bob')).toEqual(await typed('/nobody'));
  });

  it('gets 120 answers a minute, and has ten pages open at a time', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 125; i++) statuses.push((await world.request('GET', '/api/pages/alice', { from: '203.0.113.9' })).status);
    expect(statuses).toEqual([...Array(120).fill(200), ...Array(5).fill(429)]);
    for (let i = 0; i < 10; i++) await pages.open(undefined, '203.0.113.10');
    expect((await world.request('GET', '/api/pages/alice/events', { from: '203.0.113.10' })).status).toBe(429);
  });
});

it('nobody writes by way of a page, its owner included', async () => {
  for (const method of ['PUT', 'POST', 'PATCH', 'DELETE']) expect((await world.api(method, '/api/pages/alice/data/todo', { as: 'alice', body: { text: 'x' } })).status, method).toBe(405);
});

describe('somebody signed in', () => {
  it('sees also what is shared with them, and never what is the owner’s alone or behind a link', async () => {
    const bobs = await pages.at('alice', 'bob');
    expect(tilesOf(bobs)).toEqual(['clock', 'notes', 'todo']);
    expect(bobs.body.viewer).toEqual({ kind: 'user', handle: 'bob' });
    expect(tilesOf(await pages.at('alice', 'carol'))).toEqual(['clock', 'todo']);
    expect((await pages.tile('notes', 'bob')).body.data).toEqual({ text: SAID.notes });
    expect((await pages.tile('notes', 'carol')).status).toBe(404);
    for (const name of ['secret', 'link']) expect((await pages.tile(name, 'bob')).status, name).toBe(404);
  });

  it('loses it at once when they are taken off the list', async () => {
    const page = await pages.open('bob');
    const news = async () => (await world.caughtUp(), page.events.splice(0).map(({ event, data }) => [event, (data as { name?: string }).name]));
    await pages.says('notes', 'before');
    expect(await news()).toEqual([['data', 'notes']]);
    await pages.tryTakeOff('alice', pages.family, 'bob');
    expect(await news()).toEqual([['page', undefined]]);
    await pages.says('notes', 'after');
    await pages.says('clock', 'tick');
    expect(await news()).toEqual([['data', 'clock']]);
    expect(tilesOf(await pages.at('alice', 'bob'))).toEqual(['clock', 'todo']);
    expect((await pages.tile('notes', 'bob')).status).toBe(404);
  });

  it('may put a tile of the page on their own board, where it stays as long as the page is on', async () => {
    await world.runner('carol');
    const place = (widget: string) => world.api('PUT', '/api/layout', { as: 'carol', body: { pinned: [{ widget, x: 0, y: 0, w: 4, h: 3 }] } });
    expect((await place('@alice/todo')).status).toBe(202);
    // Whatever is not shared with her is refused like what does not exist.
    const refused = async (widget: string) => (await place(widget)).text.replace(widget, 'REF');
    const missing = await refused('@alice/ghost');
    expect(JSON.parse(missing).error.code).toBe('invalid_layout');
    for (const widget of ['@alice/notes', '@alice/secret', '@alice/link', '@nobody/todo']) expect(await refused(widget), widget).toBe(missing);

    await publish(world, 'carol', boardFiles({ 'board.json': boardWith('@alice/todo') }));
    const onBoard = async () => (await world.api('GET', '/api/board', { as: 'carol' })).body.widgets['@alice/todo'];
    expect((await onBoard()).shared.via).toEqual(['page']);
    expect((await pages.read('carol', 'alice/todo')).body.data).toEqual({ text: SAID.todo });
    // It is no share with her in particular.
    expect((await pages.shownTo('carol')).map(({ ref }) => ref)).toEqual(['@alice/clock', '@bob/shared']);
    const heard = await pages.page('carol');
    await pages.set('alice', { enabled: false });
    expect(heard().map(({ event }) => event)).toContain('shared');
    expect(await onBoard()).toBeUndefined();
    expect((await pages.read('carol', 'alice/todo')).status).toBe(404);
  });
});

it('a page that is switched off is gone at once, for those who have it open too, and comes back as it was', async () => {
  const open: EventStream[] = [await pages.open(), await pages.open('bob')];
  const document = await todoAt();
  expect((await pages.set('alice', { enabled: false })).body).toMatchObject({ enabled: false, about: 'Things I share' });
  for (const page of open) await page.ended;
  expect(await get('/api/pages/alice')).toEqual(await get('/api/pages/nobody'));
  expect((await pages.tile('todo')).status).toBe(404);
  expect((await world.widget(document)).status).toBe(404);
  await pages.set('alice', { enabled: true });
  expect(tilesOf(await pages.at('alice'))).toEqual(['todo']);
});

it('a handle that is a path of the server has no page, and works otherwise', async () => {
  // Nobody can take such a handle; an account may have had it before it was one.
  world.db.prepare("INSERT INTO users (id, handle, name, password, created_at) VALUES (?, 'ab', 'Short', '', '2026-01-01T00:00:00.000Z')").run(idFor('ab'));
  await world.restart();
  await world.session('ab');
  expect(code(await pages.set('ab', { enabled: true }))).toEqual([409, 'reserved_handle']);
  expect((await world.api('GET', '/api/me/page', { as: 'ab' })).body).toMatchObject({ enabled: false, unavailable: 'reserved_handle' });
  expect((await world.api('GET', '/api/board', { as: 'ab' })).status).toBe(200);
});
