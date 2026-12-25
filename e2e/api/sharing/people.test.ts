// A tile that knows its people: the switch, which is the owner's and only where people are named; what each
// person answers, and exactly what the tile is given; and the marks that only their person sets. Whose page
// it is, is in people-origin.test.ts, what ends a yes in people-ends.test.ts, and what the page does (the
// step that asks each person, a press on the frame, the notice) in e2e/tests/people.spec.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeOf } from '../support/asks-world.ts';
import { CHORES, Knowing, PLAIN } from '../support/people-world.ts';
import type { Received } from '../support/wire.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
let tile: Knowing;

beforeEach(async () => {
  world = await createWorld({ at: '2026-12-01T10:00:00.000Z' });
  tile = await Knowing.on(world);
});
afterEach(() => world.close());

const REFUSED = { status: 404 };

describe('the switch', () => {
  it('is refused for a tile that is not made for it, for one shared with nobody by name or with everyone, and with more than 30 people', async () => {
    expect(codeOf(await tile.tryShare('alice', { lists: [tile.family], people: true }, 'plain'))).toBe('people_not_offered');
    expect(codeOf(await tile.trySwitch(true, { lists: [] }))).toBe('people_need_list');
    // Everyone on this server names nobody.
    expect(codeOf(await tile.trySwitch(true, { everyone: 'view' }))).toBe('people_named_only');
    const club = Array.from({ length: 30 }, (_, i) => `member${i}`);
    await world.addUsers(...club);
    expect(codeOf(await tile.trySwitch(true, { lists: [await tile.list('alice', 'Club', ...club)] }))).toBe('too_many_people');
    expect(await tile.knows()).toBe(false);
  });

  it('is not on by what the tile says: the owner switches it, in a share, and the log says so', async () => {
    expect(await tile.share('alice', { lists: [tile.family] }, 'chores')).not.toHaveProperty('people');
    // It is offered to the owner alone.
    const own = (await tile.owners()).widgets.chores;
    expect([own, own?.peopleOffer]).toEqual([expect.not.objectContaining({ people: expect.anything() }), {}]);
    expect((await tile.shownTo('bob'))[0]).not.toHaveProperty('people');
    expect(await tile.tryState('bob')).toMatchObject(REFUSED);
    expect((await tile.switch(true)).people).toBe(true);
    expect((await tile.log('alice'))[0]!.changeSaid!.code).toBe('share.people_on');
    // A share that says nothing of it leaves it on.
    expect((await tile.share('alice', { lists: [[tile.family, 'edit']] }, 'chores')).people).toBe(true);
    expect(await tile.switch(false)).not.toHaveProperty('people');
  });

  it('is the owner’s, with their session: no other person’s and not the workspace’s', async () => {
    await tile.switch(true);
    // Bob has no other than his own: this is of a tile of that name on his board.
    await tile.tryShare('bob', { people: false }, 'chores');
    expect((await world.api('PUT', '/api/shares/chores', { token: 'alice', body: { lists: [], instance: false, people: false } })).status).toBe(403);
    expect(await tile.knows()).toBe(true);
  });

  it('goes off in the same step in which the tile is shared with everyone, and not without', async () => {
    await tile.switch(true);
    expect(codeOf(await tile.tryShare('alice', { lists: [[tile.family, 'edit']], everyone: 'view' }, 'chores'))).toBe('people_named_only');
    expect(await tile.knows()).toBe(true);
    // Dave, on no list, is no person of it and is told nothing of it.
    for (const answer of [await tile.tryState('dave'), await tile.tryMark('dave', 'k'), await tile.tryAnswer('dave', 'yes')]) expect(answer).toMatchObject(REFUSED);
    await tile.switch(false, { everyone: 'view' });
    expect(await tile.knows()).toBe(false);
    expect((await tile.shownTo('dave')).find(({ name }) => name === 'chores')).not.toHaveProperty('people');
  });

  it('is not of the owner’s page: that shows the tile without its people, to anyone', async () => {
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    await tile.switch(true, { page: true });
    await tile.answer('carol', 'yes');
    for (const as of [undefined, 'bob']) {
      const { status, body, text } = await world.api('GET', '/api/pages/alice', { as });
      expect([status, body.widgets.chores]).toEqual([200, expect.not.objectContaining({ people: expect.anything() })]);
      expect(text).not.toContain('Carol Cousin');
    }
    // The step that asks a person says where else the tile is shown.
    expect((await tile.shownTo('bob'))[0]!.people!.alsoShown).toEqual(['page']);
  });

  it('waits while the tile’s lists have more than 30 people, and the tile knows them again when they are fewer', async () => {
    await tile.switch(true);
    await tile.answer('bob', 'yes');
    const bob = await tile.idOf('bob');
    const club = Array.from({ length: 28 }, (_, i) => `member${i}`);
    await world.addUsers(...club);
    await tile.share('alice', { lists: [[tile.family, 'edit'], await tile.list('alice', 'Club', ...club)] }, 'chores');
    expect(await tile.tryState('bob')).toMatchObject(REFUSED);
    expect((await tile.owners()).widgets.chores).not.toHaveProperty('people');
    await tile.share('alice', { lists: [[tile.family, 'edit']] }, 'chores');
    expect(await tile.idOf('bob')).toBe(bob);
  });
});

describe('what the tile is given', () => {
  beforeEach(() => tile.switch(true));

  it('is each person who said yes, by a number of the tile’s own and the name they chose, and who of them looks; nothing of one who said no or did not answer, and never a handle', async () => {
    expect(await tile.state('bob')).toEqual({ people: [], me: null, marks: {} });
    expect((await tile.owners()).widgets.chores!.people).toEqual({ answer: null, others: 2 });
    for (const [person, answer] of [['alice', 'yes'], ['bob', 'yes'], ['carol', 'no']] as const) await tile.answer(person, answer);
    const [alice, bob] = [await tile.idOf('alice'), await tile.idOf('bob')];
    for (const id of [alice, bob]) expect(id).toMatch(/^pp_[A-Za-z0-9_-]{16}$/);
    // These fields and no other.
    const people = [{ id: alice, name: 'Alice Owner', owner: true }, { id: bob, name: 'Bob Brother' }];
    for (const [person, me] of [['alice', alice], ['bob', bob], ['carol', null]] as const) expect(await tile.state(person), person).toEqual({ people, me, marks: {} });
    expect((await tile.tryState('carol')).text).not.toMatch(/"(alice|bob|carol)"/);
  });

  it('is another number of the same person in another tile, and a new one after a no', async () => {
    await tile.board({ chores: CHORES, plain: PLAIN, games: CHORES });
    await tile.share('alice', { lists: [tile.family], people: true }, 'games');
    for (const name of ['chores', 'games']) await tile.answer('bob', 'yes', name);
    const first = await tile.idOf('bob');
    expect(await tile.idOf('bob', 'games')).not.toBe(first);
    await tile.answer('bob', 'yes');
    expect(await tile.idOf('bob')).toBe(first);
    // What the tile kept under the old number no longer points to them.
    await tile.answer('bob', 'no');
    expect(await tile.idOf('bob')).toBeNull();
    await tile.answer('bob', 'yes');
    expect(await tile.idOf('bob')).not.toBe(first);
  });

  it('is what the person finds in their settings, with their own marks there', async () => {
    await tile.answer('bob', 'yes');
    await tile.mark('bob', 't1', { text: 'Take the bins out' });
    expect(await tile.answers('bob')).toEqual([
      {
        ...{ owner: { handle: 'alice', name: 'Alice Owner' }, widget: 'chores', title: 'Chores', answer: 'yes', at: expect.any(String) },
        marks: [{ key: 't1', value: { text: 'Take the bins out' }, at: expect.any(String) }],
      },
    ]);
  });

  it('changes for all when somebody says yes; that somebody said no is told to nobody but them', async () => {
    for (const person of ['alice', 'carol']) await tile.answer(person, 'yes');
    const pages: Record<string, () => Received[]> = {};
    for (const person of ['alice', 'bob', 'carol']) pages[person] = await tile.page(person);
    const told = async () => {
      await world.caughtUp();
      return Object.fromEntries(Object.entries(pages).map(([person, events]) => [person, events().filter(({ event }) => event === 'people').length]));
    };
    await tile.answer('bob', 'no');
    expect(await told()).toEqual({ alice: 0, bob: 1, carol: 0 });
    await tile.answer('bob', 'yes');
    expect(await told()).toEqual({ alice: 1, bob: 1, carol: 1 });
    await tile.mark('bob', 'dishes', { text: 'Dishes' });
    await world.caughtUp();
    expect(pages.carol!().filter(({ event }) => event === 'people')).toEqual([
      { event: 'people', data: { ref: '@alice/chores', key: 'dishes', marks: [{ by: { id: await tile.idOf('bob'), name: 'Bob Brother' }, value: { text: 'Dishes' }, at: expect.any(String) }] } },
    ]);
  });

  it('is nothing of people for a tile that does not know them, in no answer about it', async () => {
    await tile.share('alice', { lists: [[tile.family, 'edit']] }, 'plain');
    const { plain } = (await tile.owners()).widgets;
    expect(Object.keys(plain!).sort()).toEqual(['manifest', 'news', 'revision', 'url']);
    expect(plain!.manifest).toEqual({ ...PLAIN, dataVersion: 1 });
    const shown = await tile.shownTo('bob');
    expect(Object.keys(shown.find(({ name }) => name === 'plain')!).sort()).toEqual(['access', 'manifest', 'name', 'owner', 'ref', 'revision', 'url', 'via']);
    // Others do not learn from its manifest that a tile could know its people.
    expect(shown.find(({ name }) => name === 'chores')!.manifest).toEqual({ version: 1, title: 'Chores', size: { w: 4, h: 3 }, dataVersion: 1 });
    expect(Object.keys((await tile.audiences('alice')).plain!).sort()).toEqual(['instance', 'lists', 'page', 'public']);
  });

  it('is nothing for the field that tiles once had for it: whoever writes "viewer" is told so', async () => {
    await tile.board({ poll: { ...PLAIN, viewer: 'name' } });
    const { widgets, problems } = await tile.owners();
    expect(JSON.stringify(widgets.poll)).not.toContain('Alice Owner');
    expect(problems).toContainEqual(expect.objectContaining({ file: 'widgets/poll/widget.json', message: expect.stringContaining('viewer') }));
  });
});

describe('marks', () => {
  beforeEach(async () => {
    await tile.switch(true);
    for (const person of ['alice', 'bob', 'carol']) await tile.answer(person, 'yes');
  });
  const names = (marks: { by: { name: string } }[]) => marks.map(({ by }) => by.name);

  it('are set and cleared by their person alone, whatever a request says', async () => {
    const bins = { text: 'Take the bins out' };
    const carol = { id: (await tile.idOf('carol'))!, name: 'Carol Cousin' };
    expect(await tile.mark('carol', 'bins', bins)).toEqual([{ by: carol, value: bins, at: expect.any(String) }]);
    for (const [method, route, more] of [['PUT', '', { value: 'x', person: 'carol' }], ['PUT', '', { value: 'x', by: carol }], ['POST', '/clear', { person: 'carol' }]] as const) {
      expect((await world.api(method, `/api/people/alice/chores/marks${route}`, { as: 'bob', body: { key: 'bins', ...more } })).status, JSON.stringify(more)).toBe(400);
    }
    expect(names(await tile.mark('bob', 'bins', bins))).toEqual(['Carol Cousin', 'Bob Brother']);
    expect(names((await tile.tryClear('bob', 'bins')).body.marks)).toEqual(['Carol Cousin']);
    const all = await tile.tryClear('bob', 'bins', true);
    expect([all.status, codeOf(all)]).toEqual([403, 'not_owner']);
    for (const token of ['alice', 'carol']) expect((await world.api('PUT', '/api/people/alice/chores/marks', { token, body: { key: 'bins' } })).status, token).toBe(403);
    expect((await tile.tryClear('alice', 'bins', true)).body).toEqual({ marks: [] });
  });

  it('are cleared by the owner for everyone, at several keys at once, also when the owner said no; and by a person their own', async () => {
    await tile.answer('alice', 'no');
    for (const key of ['a', 'b', 'c']) await tile.mark('carol', key);
    expect((await tile.tryClear('alice', ['a', 'b'], true)).body).toEqual({ keys: { a: [], b: [] } });
    expect(Object.keys((await tile.state('bob')).marks)).toEqual(['c']);
    expect((await tile.tryClear('carol', ['c'])).body).toEqual({ keys: { c: [] } });
    expect((await tile.tryClear('carol', Array.from({ length: 501 }, (_, i) => `k${i}`))).status).toBe(400);
  });

  it('are not for a person whom the tile does not know, whether they said no or did not answer', async () => {
    await tile.answer('carol', 'no');
    await tile.tryTakeOff('alice', tile.family, 'bob');
    await tile.tryAdd('alice', tile.family, 'bob');
    for (const person of ['bob', 'carol']) {
      const refused = await tile.tryMark(person, 'bins');
      expect([refused.status, codeOf(refused)], person).toEqual([403, 'unnamed']);
    }
  });

  it('go with their person’s yes', async () => {
    await tile.mark('bob', 'dishes', { text: 'Dishes' });
    await tile.answer('bob', 'no');
    expect((await tile.state('carol')).marks).toEqual({});
    await tile.answer('bob', 'yes');
    expect((await tile.state('carol')).marks).toEqual({});
  });

  it('have a key of 1 to 120 characters and at most 1 KB, 60 a minute and person, and 500 keys a tile', async () => {
    await tile.mark('bob', 'big', 'x'.repeat(1022));
    const large = await tile.tryMark('bob', 'big', 'x'.repeat(1023));
    expect([large.status, codeOf(large)]).toEqual([413, 'mark_too_large']);
    for (const key of ['', 'k'.repeat(121), 'a\nb']) expect((await tile.tryMark('bob', key)).status, key).toBe(400);
    await world.pass(60_000);
    for (let i = 1; i < 500; i++) {
      if (i % 60 === 0) await world.pass(60_000);
      await tile.mark('carol', `key-${i}`);
    }
    await world.pass(60_000);
    const more = await tile.tryMark('bob', 'one-more');
    expect([more.status, codeOf(more)]).toEqual([409, 'too_many_keys']);
    // Beside another's there is room, and then for this minute no more.
    const answers = [];
    for (let i = 0; i < 61; i++) answers.push(await tile.tryMark('bob', 'key-1', i));
    expect(answers[0]!.status).toBe(200);
    expect(answers.at(-1)!.status).toBe(429);
    expect(Number(answers.at(-1)!.headers.get('retry-after'))).toBeGreaterThan(0);
    await tile.mark('carol', 'key-1');
  });
});
