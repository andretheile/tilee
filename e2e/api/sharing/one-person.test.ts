// A tile shared with one person, by their handle and without a list: what each right lets them do, what is
// left of it once it ends, and that whoever guesses handles learns nothing by it. What the page makes of it
// is in e2e/tests/share-person.spec.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, publish } from '../support/board.ts';
import { boardWith, refusalOf, Sharing } from '../support/shares.ts';
import type { BoardResponse } from '../support/types.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const TODO = { version: 1, title: 'To-do', de: { title: 'Aufgaben' } };
const files = (more: Record<string, string> = {}) => boardFiles({ 'widgets/todo/widget.json': JSON.stringify(TODO), ...more });

let world: World;
let sharing: Sharing;
beforeEach(async () => {
  world = await createWorld();
  sharing = new Sharing(world);
  await world.addUsers('alice', 'bob', 'carol');
  await publish(world, 'alice', files());
  await sharing.put('alice', { items: ['milk'] });
});
afterEach(closeWorlds);

const code = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];
const board = async (as: string) => (await world.api<BoardResponse>('GET', '/api/board', { as })).body;
/** The person has these tiles on their board. */
const pins = (person: string, ...tiles: string[]) => publish(world, person, { 'theme.json': '{"version":1}', 'board.json': boardWith(...tiles) });
const ofAlice = async () => (await world.api('GET', '/api/data/todo', { as: 'alice' })).body;
const nothingThere = async (as: string) => refusalOf(await sharing.read(as, 'alice/ghost'));
const shareNotices = async (as: string) => (await world.api('GET', '/api/notices', { as })).body.notices.filter(({ kind }: { kind: string }) => kind.startsWith('share'));
const ways = async (as: string) => (await sharing.shownTo(as)).map(({ ref, via, access }) => [ref, via, access]);
const ALICE = { handle: 'alice', name: 'Alice Example' };
const bobMay = (access: string) => ({ handle: 'bob', name: 'Bob Example', access });

describe('each right', () => {
  it('"can look": the person sees the tile and its contents live and changes nothing, and nobody else sees it', async () => {
    expect(await sharing.give('alice', 'bob')).toEqual({ lists: [], persons: [bobMay('view')], instance: false, public: null, page: false });
    expect(await ways('bob')).toEqual([['@alice/todo', ['person'], 'view']]);
    expect((await sharing.read('bob', 'alice/todo')).body).toMatchObject({ data: { items: ['milk'] } });
    const heard = await sharing.page('bob');
    const before = await ofAlice();
    expect((await sharing.write('bob', 'alice/todo', { items: [] })).status).toBe(403);
    expect(await ofAlice()).toEqual(before);
    await sharing.put('alice', { items: ['milk', 'tea'] });
    expect(heard()).toEqual([expect.objectContaining({ event: 'shared-data', data: expect.objectContaining({ ref: '@alice/todo', data: { items: ['milk', 'tea'] } }) })]);
    // This tile, and not her board; him, and nobody beside him.
    expect(refusalOf(await sharing.read('bob', 'alice/notes'))).toEqual(await nothingThere('bob'));
    expect(await ways('carol')).toEqual([]);
    expect(refusalOf(await sharing.read('carol', 'alice/todo'))).toEqual(await nothingThere('carol'));
  });

  it('"can tick and add": the person changes the contents, by their name, and never whom the tile is shared with', async () => {
    expect((await sharing.give('alice', 'bob', 'edit')).persons).toEqual([bobMay('edit')]);
    expect((await sharing.write('bob', 'alice/todo', { items: ['bread'] })).status).toBe(200);
    expect(await ofAlice()).toMatchObject({ data: { items: ['bread'] }, by: { id: 'bob' } });
    const before = await sharing.audiences('alice');
    // What he asks for names tiles of his own.
    expect(code(await sharing.tryGive('bob', 'carol', 'edit'))).toEqual([409, 'not_published']);
    expect((await sharing.stop('bob', 'bob')).status).toBe(200);
    expect((await world.api('POST', '/api/shares/todo/public-link', { as: 'bob' })).status).toBe(409);
    expect(await sharing.audiences('alice')).toEqual(before);
  });

  it('is changed in its place and at once; the strongest one counts, and the others stay', async () => {
    await sharing.give('alice', 'bob');
    await sharing.give('alice', 'carol', 'edit');
    const heard = await sharing.page('bob');
    expect((await sharing.give('alice', 'bob', 'edit')).persons?.map(({ handle, access }) => [handle, access])).toEqual([['bob', 'edit'], ['carol', 'edit']]);
    expect(heard().map(({ event }) => event)).toContain('shared');
    expect((await sharing.write('bob', 'alice/todo', { items: ['a'] })).status).toBe(200);
    await sharing.give('alice', 'bob');
    expect((await sharing.write('bob', 'alice/todo', { items: ['b'] })).status).toBe(403);
    // On a list that may change it, he may.
    const family = await sharing.list('alice', 'Family', 'bob');
    expect((await sharing.share('alice', { lists: [[family, 'edit']] })).persons?.map(({ handle }) => handle)).toEqual(['bob', 'carol']);
    expect(await ways('bob')).toEqual([['@alice/todo', ['person', 'list'], 'edit']]);
    expect((await sharing.write('bob', 'alice/todo', { items: ['c'] })).status).toBe(200);
    await sharing.stop('alice', 'bob');
    expect(await ways('bob')).toEqual([['@alice/todo', ['list'], 'edit']]);
  });

  it('is for a published tile and one of two, and not for the owner', async () => {
    expect(code(await sharing.tryGive('alice', 'bob', 'view', 'ghost'))).toEqual([409, 'not_published']);
    expect((await sharing.tryGive('alice', 'bob', 'own')).status).toBe(400);
    expect((await world.api('PUT', '/api/shares/todo/people/bob', { as: 'alice', body: { access: 'view', page: true } })).status).toBe(400);
    expect(code(await sharing.tryGive('alice', 'alice'))).toEqual([400, 'own_tile']);
    expect(await sharing.audiences('alice')).toEqual({});
  });

  it('is told to the workspace of the owner by the number of people, never who', async () => {
    await sharing.give('alice', 'bob');
    await sharing.give('alice', 'carol', 'edit');
    const { body, text } = await world.api('GET', '/api/workspace/shares', { token: 'alice' });
    expect(body.widgets.todo).toMatchObject({ lists: ['2 people by name'], edit: ['1 person by name'] });
    expect(text).not.toMatch(/bob|carol/i);
  });
});

describe('a person it is no longer shared with', () => {
  it('sees and changes nothing at once, hears nothing more, and is answered as of a tile that is not there', async () => {
    await sharing.give('alice', 'bob', 'edit');
    await pins('bob', '@alice/todo');
    expect((await sharing.write('bob', 'alice/todo', { items: ['his'] })).status).toBe(200);
    expect((await board('bob')).widgets['@alice/todo']).toBeDefined();
    const stopped = await sharing.stop('alice', 'bob');
    expect(stopped.body.persons).toBeUndefined();
    const heard = await sharing.page('bob');
    for (const answer of [await sharing.read('bob', 'alice/todo'), await sharing.write('bob', 'alice/todo', { items: [] })]) expect(refusalOf(answer)).toEqual(await nothingThere('bob'));
    expect(await ways('bob')).toEqual([]);
    expect((await board('bob')).widgets['@alice/todo']).toBeUndefined();
    await sharing.put('alice', { items: ['secret'] });
    await publish(world, 'alice', files({ 'widgets/todo/index.html': '<!doctype html><p>v2</p>' }));
    expect(heard()).toEqual([]);
    expect(await shareNotices('bob')).toEqual([]);
  });

  it('is told by their board whose it was, by the title it had for them, and nothing that came after', async () => {
    await sharing.give('alice', 'bob');
    await pins('bob', '@alice/todo');
    expect((await board('bob')).ended).toBeUndefined();
    await sharing.stop('alice', 'bob');
    const ended = { '@alice/todo': { owner: ALICE, title: { title: 'To-do', de: { title: 'Aufgaben' } } } };
    expect((await board('bob')).ended).toEqual(ended);
    // A new title since then is none of his.
    await publish(world, 'alice', files({ 'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Surprise for Bob' }) }));
    const later = await world.api('GET', '/api/board', { as: 'bob' });
    expect(later.body.ended).toEqual(ended);
    expect(later.text).not.toContain('Surprise');
    // Off his board, the title is forgotten, also when the reference comes back.
    await pins('bob');
    expect((await board('bob')).ended).toBeUndefined();
    await pins('bob', '@alice/todo');
    expect((await board('bob')).ended).toBeUndefined();
    // Shared again, all is as before.
    await sharing.give('alice', 'bob');
    const again = await board('bob');
    expect(again.widgets['@alice/todo']).toBeDefined();
    expect(again.ended).toBeUndefined();
  });

  it('reads the same whatever ended it: the share, the tile, or that the owner was suspended', async () => {
    await sharing.give('alice', 'bob');
    await pins('bob', '@alice/todo');
    await board('bob');
    await sharing.stop('alice', 'bob');
    const { ended, problems } = await board('bob');
    expect(ended).toBeDefined();
    await sharing.give('alice', 'bob');
    await board('bob');
    await world.admin('suspend', 'alice');
    expect(await board('bob')).toMatchObject({ ended, problems });
    await world.admin('unsuspend', 'alice');
    await world.session('alice');
    const { 'widgets/todo/index.html': _, 'widgets/todo/widget.json': __, ...left } = files();
    await publish(world, 'alice', { ...left, 'board.json': boardWith() });
    expect(await board('bob')).toMatchObject({ ended, problems });
    // The tile left her board, and with it the share: one made again under its name is not shared.
    await publish(world, 'alice', files());
    expect(await ways('bob')).toEqual([]);
  });

  it('a reference that was never shared does not say whether there is such a tile or such a person', async () => {
    await pins('bob', '@alice/todo', '@alice/ghost', '@nobody/todo');
    const { ended, problems } = await board('bob');
    expect(ended).toBeUndefined();
    expect(problems).toHaveLength(3);
    expect(new Set(problems.map(({ message }) => message.replace(/@\S+/, 'REF'))).size).toBe(1);
  });
});

it('whoever leaves ends what this owner shares with them one by one, and only that, and the owner reads in the log who left', async () => {
  await sharing.give('alice', 'bob');
  await sharing.give('alice', 'bob', 'view', 'notes');
  await sharing.give('alice', 'carol');
  const family = await sharing.list('alice', 'Family', 'bob');
  await sharing.share('alice', { lists: [family] }, 'notes');
  await pins('bob', '@alice/todo');
  await board('bob');
  const [notes, todo] = [{ ref: '@alice/notes', title: 'Notes' }, { ref: '@alice/todo', title: 'To-do' }];
  expect((await world.api('GET', '/api/lists', { as: 'bob' })).body.memberOf).toEqual([
    { id: null, owner: ALICE, tiles: [notes, todo] },
    { id: family, owner: ALICE, tiles: [notes] },
  ]);
  const leave = (owner: string) => world.api('DELETE', `/api/shared/${owner}`, { as: 'bob' });
  const left = await leave('alice');
  expect(left.body).toEqual({ ok: true });
  expect(await ways('bob')).toEqual([['@alice/notes', ['list'], 'view']]);
  expect(await ways('carol')).toHaveLength(1);
  // It was he who ended it: his board does not say that she did.
  expect((await board('bob')).ended).toBeUndefined();
  expect((await sharing.log('alice')).map(({ change }) => change)).toContain('Bob Example (@bob) no longer wants to see what you share');
  // Somebody who shares nothing with him, nobody, and himself: the same answer.
  for (const other of ['carol', 'nobody', 'bob']) expect(refusalOf(await leave(other)), other).toEqual(refusalOf(left));
});

it('the notice says who shares which tile, once for a person who is named and on a list', async () => {
  const list = await sharing.list('alice', 'People I owe money', 'bob');
  await sharing.share('alice', { lists: [list] });
  await sharing.give('alice', 'bob');
  expect(await shareNotices('bob')).toMatchObject([{ kind: 'share', ref: '@alice/todo', owner: ALICE }]);
  await sharing.share('alice', {});
  expect(await shareNotices('bob')).toHaveLength(1);
  await sharing.stop('alice', 'bob');
  expect(await shareNotices('bob')).toEqual([]);
});

describe('naming a person', () => {
  it('goes by the full address as by the handle; somebody on another server is told apart, and is no guess', async () => {
    const here = new URL(world.origin).host;
    for (const typed of [`bob@${here}`, `@Bob@${here.toUpperCase()}`, '@bob']) {
      expect((await sharing.give('alice', typed)).persons, typed).toEqual([bobMay('view')]);
      await sharing.stop('alice', 'bob');
    }
    const list = await sharing.list('alice', 'Family', `carol@${here}`);
    const both = [{ handle: 'bob', access: 'view' }, { handle: `bob@${here}`, access: 'edit' }];
    expect((await world.api('POST', '/api/shares', { as: 'alice', body: { widgets: ['todo'], lists: [], instance: false, persons: both } })).body.widgets.todo.persons).toEqual([bobMay('edit')]);
    for (let i = 0; i < 40; i++) expect(code(await sharing.tryGive('alice', 'bob@example.org'))).toEqual([404, 'other_server']);
    expect(code(await sharing.tryAdd('alice', list, 'bob@example.org'))).toEqual([404, 'other_server']);
    expect(code(await sharing.tryGive('alice', 'nobody'))).toEqual([404, 'unknown_user']);
    expect(refusalOf(await sharing.tryGive('alice', `nobody@${here}`))).toEqual(refusalOf(await sharing.tryGive('alice', 'nobody')));
  });

  it('that nobody has is answered alike for a tile and for a list, and never with a name or how close it was', async () => {
    const family = await sharing.list('alice', 'Family');
    for (const guess of ['bo', 'bobb', 'bob-example', 'nobody', 'Bob Example']) {
      const here = await sharing.tryGive('alice', guess);
      expect(refusalOf(here), guess).toEqual(refusalOf(await sharing.tryAdd('alice', family, guess)));
      expect(here.status).toBe(404);
      expect(here.text).not.toContain('Example"');
    }
    expect(await sharing.audiences('alice')).toEqual({});
    // Taking it away answers the same for somebody who never had it and for nobody.
    expect(refusalOf(await sharing.stop('alice', 'carol'))).toEqual(refusalOf(await sharing.stop('alice', 'nobody')));
  });

  it('after 30 handles that nobody has, on any way, no new one is looked up for up to an hour; the people known already still are', async () => {
    await sharing.give('alice', 'bob');
    const family = await sharing.list('alice', 'Family');
    const atOnce = (handle: string) => world.api('POST', '/api/shares', { as: 'alice', body: { widgets: ['notes'], lists: [], instance: false, persons: [{ handle, access: 'view' }] } });
    const everyWay = [(handle: string) => sharing.tryGive('alice', handle), (handle: string) => sharing.tryAdd('alice', family, handle), atOnce];
    for (let i = 0; i < 30; i++) expect((await everyWay[i % 3]!(`guess${i}`)).status, String(i)).toBe(404);
    for (const way of everyWay) {
      const [hit, miss] = [await way('carol'), await way('nobody')];
      expect(hit.status).toBe(429);
      expect(refusalOf(hit)).toEqual(refusalOf(miss));
      expect(Number(hit.headers.get('retry-after'))).toBeGreaterThan(3000);
      expect(Number(hit.headers.get('retry-after'))).toBeLessThanOrEqual(3600);
    }
    expect(await ways('carol')).toEqual([]);
    await sharing.give('alice', 'bob', 'edit');
    expect((await sharing.tryAdd('alice', family, 'bob')).status).toBe(200);
    // It counts for her alone.
    await publish(world, 'bob');
    await sharing.give('bob', 'carol');
  });
});

it('a tile that knows its people knows those named one by one, and forgets whoever it is no longer shared with', async () => {
  await publish(world, 'alice', files({ 'widgets/todo/widget.json': JSON.stringify({ ...TODO, people: true }), 'widgets/todo/index.html': '<!doctype html><p id="v"></p><script>board.onPeople(() => {});</script>' }));
  const people = async () => (await world.api('GET', '/api/people/alice/todo', { as: 'alice' })).text;
  const answer = (as: string) => world.api('PUT', '/api/people/alice/todo/answer', { as, body: { answer: 'yes' } });
  expect(code(await sharing.tryShare('alice', { people: true }))).toEqual([409, 'people_need_list']);
  await sharing.give('alice', 'bob');
  expect((await sharing.share('alice', { people: true })).people).toBe(true);
  expect((await answer('bob')).status).toBe(200);
  expect(await people()).toContain('Bob Example');
  expect((await answer('carol')).status).toBe(404);
  // With the last person the switch goes, and with each their answer.
  expect((await sharing.stop('alice', 'bob')).body.people).not.toBe(true);
  expect((await sharing.log('alice')).some(({ change }) => change.includes('isn’t shared with anyone by name any longer'))).toBe(true);
  await sharing.give('alice', 'bob');
  await sharing.share('alice', { people: true });
  expect(await people()).not.toContain('Bob Example');
});
