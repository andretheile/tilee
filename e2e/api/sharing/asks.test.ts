// Questions to the people who have a tile: who may ask whom, who learns what of a question and its
// answers, and what one may hold. How it ends is in asks-settled.test.ts, what an assistant prepares in
// asks-prepared.test.ts. The window, the strip and the bell are in e2e/tests/asks.spec.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Asking, codeOf, createAsking } from '../support/asks-world.ts';
import type { AsksResponse } from '../support/types.ts';
import { DAY_MS, type World } from '../support/world.ts';

let asking: Asking;
let world: World;

beforeEach(async () => {
  asking = await createAsking({ at: '2027-01-04T11:00:00Z' });
  world = asking.world;
});
afterEach(() => asking.close());

const OWNER = { id: 'alice', name: 'Alice', owner: true };

describe('who may ask whom', () => {
  it('the owner asks the people the tile is shared with by name, one by one and through a list, and nobody else', async () => {
    expect((await asking.whom('alice')).body).toEqual({ people: [], knows: false });
    await asking.rides('bob');
    await asking.share('alice', { lists: [await asking.list('alice', 'Family', 'carol')], everyone: 'view' }, 'rides');
    // Dave has the tile as everyone on this server has, which names nobody.
    expect((await asking.read('dave', 'alice/rides')).status).toBe(200);
    expect((await asking.whom('alice')).body.people).toEqual([{ id: 'bob', name: 'Bob' }, { id: 'carol', name: 'Carol' }]);
    for (const id of ['dave', 'alice', 'nobody-there']) expect(codeOf(await asking.tryAsk('alice', ['bob', id])), id).toBe('cannot_ask');
    expect((await asking.all('bob')).asks).toEqual([]);
    await asking.ask('alice', ['bob', 'carol']);
  });

  it('somebody who may change it asks the owner, and of the others only those whom the tile names to them already', async () => {
    await asking.give('alice', 'bob', 'edit', 'rides');
    await asking.rides('carol', 'dave');
    expect((await asking.whom('bob')).body).toEqual({ people: [OWNER], knows: false });
    // The switch alone names nobody: each says yes for themselves.
    await asking.share('alice', { people: true }, 'rides');
    expect((await asking.whom('bob')).body.people).toEqual([OWNER]);
    await asking.named('carol', 'yes');
    await asking.named('dave', 'no');
    const { people, knows } = (await asking.whom('bob')).body;
    // By the tile's own number for Carol, never her handle, and nothing of Dave.
    expect([knows, people]).toEqual([true, [OWNER, { id: expect.stringMatching(/^pp_/), name: 'Carol' }]]);
    for (const id of ['carol', 'dave']) expect(codeOf(await asking.tryAsk('bob', [id])), id).toBe('cannot_ask');
    await asking.ask('bob', ['alice', people[1]!.id]);
  });

  it('nobody else: not somebody who only looks, not somebody without the tile, no workspace', async () => {
    await asking.rides('bob');
    expect((await asking.whom('bob')).status).toBe(404);
    expect(codeOf(await asking.tryAsk('bob', ['alice']))).toBe('may_not_ask');
    expect((await asking.whom('erin')).status).toBe(404);
    const [none, ghost] = [await asking.tryAsk('erin', ['alice']), await asking.tryAsk('erin', ['alice'], { widget: 'ghost' })];
    expect([none.status, none.text]).toEqual([404, ghost.text]);
    for (const [method, url] of [['GET', '/api/asks'], ['POST', '/api/asks'], ['GET', '/api/asks/alice/rides/people'], ['PUT', '/api/asks/as_x/answer'], ['GET', '/api/me/ask-stops']] as const) {
      expect((await world.api(method, url, { token: 'alice', ...(method === 'GET' ? {} : { body: {} }) })).status, url).toBeOneOf([401, 403]);
    }
  });

  it('of a tile that is shared with everyone and with nobody by name there is nobody to ask but its owner', async () => {
    await asking.share('alice', { everyone: 'edit' }, 'rides');
    expect((await asking.whom('alice')).body.people).toEqual([]);
    expect((await asking.whom('erin')).body.people).toEqual([OWNER]);
  });
});

describe('who sees what', () => {
  it('names for the asker and the owner; numbers for the others who were asked; nothing for who was not', async () => {
    await asking.rides('bob', 'carol', 'dave');
    const id = await asking.ask('alice', ['bob', 'carol'], { need: 0 });
    await asking.answer('carol', id, 1);
    expect(await asking.seen('alice', id)).toMatchObject({
      ...{ ref: 'rides', title: 'Rides', byMe: true, asked: 2, counts: [0, 1], ending: null, gone: 0 },
      people: [{ id: 'bob', name: 'Bob', answer: null }, { id: 'carol', name: 'Carol', answer: 1 }],
    });
    const theirs = await world.api<AsksResponse>('GET', '/api/asks', { as: 'bob' });
    expect(theirs.body.asks).toMatchObject([{ id, ref: '@alice/rides', asker: 'Alice', owner: 'Alice', byMe: false, byOwner: true, asked: 2, counts: [0, 1], mine: { answer: null } }]);
    expect(theirs.text).not.toMatch(/Carol|people/);
    expect((await asking.all('dave')).asks).toEqual([]);
    expect((await asking.tryAnswer('dave', id, 0)).status).toBe(404);
    // Nobody but the asker and the owner has the asker's buttons.
    for (const as of ['bob', 'dave']) {
      for (const button of ['again', 'close'] as const) expect((await asking.press(as, id, button)).status, `${as} ${button}`).toBe(404);
      expect((await asking.tryDelete(as, id)).status, as).toBe(404);
    }
  });

  it('of a question by somebody who may change it: the owner sees the names, those who were asked see each other only where both said yes to it', async () => {
    await asking.give('alice', 'bob', 'edit', 'rides');
    await asking.rides('carol', 'dave');
    await asking.share('alice', { people: true }, 'rides');
    for (const person of ['carol', 'dave']) await asking.named(person, 'yes');
    const id = await asking.ask('bob', (await asking.whom('bob')).body.people.map((one) => one.id), { need: 0 });
    await asking.answer('carol', id, 0);
    const owners = (await asking.seen('alice', id))!;
    expect([owners.people!.map((one) => one.id), owners.mine]).toEqual([['alice', 'carol', 'dave'], { answer: null }]);
    // The asker has them by the tile's own numbers.
    const askers = await world.api<AsksResponse>('GET', '/api/asks', { as: 'bob' });
    expect(askers.body.asks[0]!.people!.map(({ name }) => name)).toEqual(['Alice', 'Carol', 'Dave']);
    expect(askers.text).not.toMatch(/"(carol|dave)"/);
    expect((await asking.seen('dave', id))!.named).toEqual([{ id: expect.stringMatching(/^pp_/), name: 'Carol', answer: 0 }]);
    // Carol says no to her name in this tile: the others see numbers, and the asker, who had her name from
    // the tile, has her no more; only that one is gone.
    await asking.named('carol', 'no');
    expect(await asking.seen('dave', id)).toMatchObject({ asked: 2, counts: [0, 0], named: [] });
    expect(await asking.seen('bob', id)).toMatchObject({ people: [{ name: 'Alice' }, { name: 'Dave' }], gone: 1 });
    expect((await asking.all('carol')).asks).toEqual([]);
  });

  it('an entry waits in the bell of each who was asked until they answer, and names the tile in their language', async () => {
    await asking.rides('bob');
    const id = await asking.ask('alice', ['bob']);
    await world.api('PUT', '/api/me', { as: 'bob', body: { language: 'de' } });
    expect(await asking.bell('bob')).toMatchObject([{ group: 'waiting', key: `ask:${id}:1`, dismissable: false, ask: { id, text: 'Who can drive on Thursday?' }, tile: { widget: '@alice/rides', title: 'Fahrten' } }]);
    expect(await asking.bell('alice')).toEqual([]);
    await asking.answer('bob', id, 1);
    expect(await asking.bell('bob')).toEqual([]);
  });

  it('the pages of everybody whom it concerns hear of it, and nobody else’s', async () => {
    await asking.rides('bob', 'carol', 'dave');
    const pages = { alice: await asking.page('alice'), bob: await asking.page('bob'), carol: await asking.page('carol'), dave: await asking.page('dave') };
    const heard = async () => {
      await world.settled();
      await world.caughtUp();
      return Object.fromEntries(Object.entries(pages).map(([person, events]) => [person, events().map(({ event }) => event).filter((event) => event !== 'trial')]));
    };
    const id = await asking.ask('alice', ['bob', 'carol'], { need: 2 });
    expect(await heard()).toEqual({ alice: ['asks'], bob: ['asks', 'notices'], carol: ['asks', 'notices'], dave: [] });
    await asking.answer('bob', id, 1);
    // That Bob answered changes Carol's numbers, not what waits for her.
    expect(await heard()).toEqual({ alice: ['asks'], bob: expect.arrayContaining(['asks', 'notices']), carol: ['asks'], dave: [] });
  });
});

describe('no more questions', () => {
  beforeEach(async () => {
    for (const person of ['bob', 'carol']) for (const tile of ['rides', 'plain']) await asking.give('alice', person, 'edit', tile);
  });

  it('about this tile: whoever asks is told that this person cannot be asked, as of anybody whom they cannot ask', async () => {
    const id = await asking.ask('alice', ['bob', 'carol'], { need: 0 });
    expect((await asking.stopAsking('bob', id, 'tile')).status).toBe(200);
    expect((await asking.all('bob')).asks).toEqual([]);
    expect(await asking.seen('alice', id)).toMatchObject({ asked: 1, gone: 1 });
    expect((await asking.whom('alice')).body.people).toEqual([{ id: 'bob', name: 'Bob', not: 'no' }, { id: 'carol', name: 'Carol' }]);
    const refused = await asking.tryAsk('alice', ['bob']);
    expect([refused.status, refused.text]).toEqual([409, (await asking.tryAsk('alice', ['dave'])).text]);
    await asking.ask('alice', ['bob'], { widget: 'plain' });
    // Taken back in the settings, by the person alone.
    const { stops } = (await world.api('GET', '/api/me/ask-stops', { as: 'bob' })).body;
    expect(stops).toMatchObject([{ tile: { title: 'Rides', owner: 'Alice' } }]);
    expect((await world.api('DELETE', `/api/me/ask-stops/${stops[0].id}`, { as: 'carol' })).status).toBe(404);
    expect((await world.api('DELETE', `/api/me/ask-stops/${stops[0].id}`, { as: 'bob' })).body).toEqual({ stops: [] });
    await asking.ask('alice', ['bob']);
  });

  it('from this person: about every tile, and others still ask', async () => {
    const id = await asking.ask('bob', ['alice']);
    await asking.stopAsking('alice', id, 'person');
    expect((await asking.seen('bob', id))!.ending).toBe('short');
    for (const widget of ['rides', 'plain']) expect(codeOf(await asking.tryAsk('bob', ['alice'], { widget })), widget).toBe('cannot_ask');
    await asking.ask('carol', ['alice']);
    expect((await asking.stopAsking('erin', id, 'person')).status).toBe(404);
  });

  it('goes with the tile, so that a later one of its name does not inherit it', async () => {
    await asking.stopAsking('bob', await asking.ask('alice', ['bob', 'carol']), 'tile');
    await asking.publish('plain');
    await asking.publish();
    await asking.rides('bob');
    expect((await asking.whom('alice')).body.people).toEqual([{ id: 'bob', name: 'Bob' }]);
  });
});

describe('the limits', () => {
  beforeEach(() => asking.rides('bob', 'carol', 'dave'));

  it('a text of 160 characters, two to five different answers of 40, no address in either, and a time within 90 days', async () => {
    const said = async (more: Record<string, unknown>) => codeOf(await asking.tryAsk('alice', ['bob'], more)) ?? 'ok';
    expect(await said({ text: 'ä'.repeat(160) })).toBe('ok');
    for (const text of ['ä'.repeat(161), ' \u202e\n ']) expect(await said({ text })).toBe('ask_text');
    expect(await said({ answers: ['a', 'b', 'c', 'd', 'e'] })).toBe('ok');
    for (const answers of [['a'], ['a', 'b', 'c', 'd', 'e', 'f'], ['a', 'A'], ['a', ''], ['a', 'b'.repeat(41)]]) expect(await said({ answers }), answers.join()).toBe('ask_answers');
    for (const text of ['Look at evil.example', 'See https://x', 'Ask @someone', 'Mail a@b.example', 'Try /start']) expect(await said({ text }), text).toBe('ask_link');
    expect(await said({ answers: ['Yes', 'www.evil.example'] })).toBe('ask_link');
    const now = await world.now();
    for (const until of [new Date(now - 1000).toISOString(), new Date(now + 91 * DAY_MS).toISOString(), 'tomorrow']) expect(await said({ until }), until).toBe('ask_until');
    expect(await said({ people: [] })).toBe('nobody_asked');
    expect(await said({ need: 2 })).toBe('ask_need');
    // Kept as one line of what can be read.
    const id = await asking.ask('alice', ['bob'], { text: '  Who\n can\u200b   drive? ' });
    expect((await asking.seen('bob', id))!.text).toBe('Who can drive?');
  });

  it('10 open questions about a tile, 20 sent a day, 10 a day to one person, asking again once a day and counted', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) ids.push(await asking.ask('alice', [i % 2 === 0 ? 'bob' : 'carol']));
    expect(codeOf(await asking.tryAsk('alice', ['bob']))).toBe('too_many_open');
    for (const id of ids) await asking.tryDelete('alice', id);
    // Deleting gives nothing back: with five more to Bob he was asked ten times today.
    for (let i = 0; i < 4; i++) await asking.ask('alice', ['bob']);
    const last = await asking.ask('alice', ['bob', 'dave']);
    expect((await asking.whom('alice')).body.people).toMatchObject([{ id: 'bob', not: 'today' }, { id: 'carol' }, { id: 'dave' }]);
    expect(codeOf(await asking.tryAsk('alice', ['bob']))).toBe('asked_enough');
    expect((await asking.press('alice', last, 'again')).status).toBe(200);
    expect(codeOf(await asking.press('alice', last, 'again'))).toBe('asked_again');
    // Bob had his ten, so that this did not come to him once more.
    expect((await asking.bell('bob')).filter(({ key }) => key.startsWith(`ask:${last}`))).toMatchObject([{ key: `ask:${last}:1` }]);
    for (let i = 0; i < 4; i++) await asking.ask('alice', ['carol']);
    expect(codeOf(await asking.tryAsk('alice', ['carol']))).toBe('too_many_asks');
    await world.pass(DAY_MS + 1000);
    await asking.ask('alice', ['bob', 'carol']);
  });
});
