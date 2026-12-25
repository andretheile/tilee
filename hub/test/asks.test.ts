// Questions to the people who have a tile, the hub's part: who may ask whom, and who learns what of it;
// one press answers and is changed until the question is settled; of two who say yes at once one is
// first; the first yes entered in the tile, or not when the place was filled meanwhile, and as the
// asker's change that can be undone; a right taken away between the question and the answer; the one
// message to the asker; "no more questions"; the limits; and what goes with a tile, a share and an
// account. The window, the strip and the bell are in e2e/tests/asks.spec.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runDeleteAccount } from '../src/admin-commands.ts';
import type { Ask, AskPeopleResponse, AsksResponse, AskStopsResponse, EarlierContentsResponse, HubEvent, NoticesResponse, PeopleState } from '../src/shared/types.ts';
import { Database } from '../src/sqlite-db.ts';
import { boardFiles, idFor, removeTempDirs, waitFor } from './helpers.ts';
import { createWorld, type World } from './world.ts';

const DAY = 24 * 60 * 60_000;
const PEOPLE = { version: 1, title: 'Rides', de: { title: 'Fahrten' }, people: true };
const PLAIN = { version: 1, title: 'Plain' };
const RIDES = { days: [{ id: 'thu', name: 'Thursday' }, { id: 'fri', name: 'Friday', who: 'Mum' }], other: 1 };

let world: World;
let skew = 0;
const now = () => Date.now() + skew;
const server = () => world.hub.context.server!;
const phone: { user: string; telegram: string | null; title: string; text: string; widget: string }[] = [];

/** Alice's board with two tiles, published. */
async function publish(widgets: Record<string, object> = { rides: PEOPLE, plain: PLAIN }): Promise<void> {
  const files = boardFiles({
    'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: Object.keys(widgets).map((widget, i) => ({ widget, x: i * 4, y: 0, w: 4, h: 3 })) }),
    ...Object.fromEntries(Object.entries(widgets).flatMap(([name, manifest]) => [[`widgets/${name}/widget.json`, JSON.stringify(manifest)], [`widgets/${name}/index.html`, '<!doctype html><p>x</p>']])),
  });
  for (const view of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'alice', body: { commit: 'abc1234', files } })).status).toBe(200);
}
async function list(name: string, ...members: string[]): Promise<string> {
  const { id } = (await world.api<{ id: string }>('POST', '/api/lists', { as: 'alice', body: { name } })).body;
  for (const member of members) expect((await world.api('PUT', `/api/lists/${id}/members/${member}`, { as: 'alice' })).status).toBe(200);
  return id;
}
const share = (widget: string, body: Record<string, unknown>) => world.api('PUT', `/api/shares/${widget}`, { as: 'alice', body: { lists: [], instance: false, ...body } });
const give = (person: string, access: 'view' | 'edit' = 'view', widget = 'rides') => world.api('PUT', `/api/shares/${widget}/people/${person}`, { as: 'alice', body: { access } });
const take = (person: string, widget = 'rides') => world.api('DELETE', `/api/shares/${widget}/people/${person}`, { as: 'alice' });
const names = (person: string, answer: 'yes' | 'no') => world.api('PUT', '/api/people/alice/rides/answer', { as: person, body: { answer } });

const whom = (as: string, widget = 'rides') => world.api<AskPeopleResponse>('GET', `/api/asks/alice/${widget}/people`, { as });
const ask = (as: string, people: string[], more: Record<string, unknown> = {}) =>
  world.api<Ask>('POST', '/api/asks', { as, body: { owner: 'alice', widget: 'rides', text: 'Who can drive on Thursday?', answers: ['Yes', 'No'], need: 1, until: null, people, ...more } });
async function asked(as: string, people: string[], more: Record<string, unknown> = {}): Promise<string> {
  const res = await ask(as, people, more);
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}
const answer = (as: string, id: string, value: number) => world.api<Ask>('PUT', `/api/asks/${id}/answer`, { as, body: { answer: value } });
const asks = async (as: string) => (await world.api<AsksResponse>('GET', '/api/asks', { as })).body.asks;
const seen = async (as: string, id: string) => (await asks(as)).find((one) => one.id === id);
const notices = async (as: string, kind: string) => (await world.api<NoticesResponse>('GET', '/api/notices', { as })).body.notices.filter((n) => n.kind === kind);
const codeOf = (res: { body: unknown }) => (res.body as { error?: { code: string } }).error?.code;
const data = async () => (await world.api<{ data: unknown; updatedAt: string; by: { id: string; name: string } | null }>('GET', '/api/data/rides', { as: 'alice' })).body;
const write = (as: string, value: unknown) => world.api('PUT', as === 'alice' ? '/api/data/rides' : '/api/shared/alice/rides/data', { as, body: value });
/** What a question's end does after its transaction: the change entered, the asker told. */
async function settled(): Promise<void> {
  const left = server().db.prepare("SELECT 1 FROM asks WHERE ending = 'settled' AND change IS NOT NULL AND entered IS NULL");
  await waitFor(() => (left.get() ? undefined : true));
  await new Promise((resolve) => setTimeout(resolve, 30));
}

beforeEach(async () => {
  skew = 0;
  phone.length = 0;
  world = await createWorld({ now, askTickMs: 0, routineTickMs: 0, lineTellTickMs: 0, deletionTimes: { logoutMs: 100, syncMs: 50, keepMs: 0, checkpointMs: 50 } });
  for (const [handle, name] of [['alice', 'Alice'], ['bob', 'Bob'], ['carol', 'Carol'], ['dave', 'Dave'], ['erin', 'Erin']] as const) world.addUser(handle, name);
  await publish();
  expect((await write('alice', RIDES)).status).toBe(200);
  vi.spyOn(server().channels, 'tellLine').mockImplementation((user, line) => {
    phone.push({ user, ...line });
    return true;
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await world.close();
});
afterAll(removeTempDirs);

describe('who may ask whom', () => {
  it('the owner asks the people the tile is shared with by name, one by one and through a list, and nobody else', async () => {
    expect((await whom('alice')).body).toEqual({ people: [], knows: false });
    await give('bob');
    await share('rides', { lists: [{ id: await list('Family', 'carol'), access: 'view' }], instance: 'view' });
    // Dave has the tile as everyone on this server has, which names nobody.
    expect((await world.api('GET', '/api/shared/alice/rides/data', { as: 'dave' })).status).toBe(200);
    expect((await whom('alice')).body.people).toEqual([
      { id: 'bob', name: 'Bob' },
      { id: 'carol', name: 'Carol' },
    ]);
    for (const id of ['dave', 'alice', 'nobody-there']) expect(codeOf(await ask('alice', ['bob', id]))).toBe('cannot_ask');
    expect(await asks('bob')).toEqual([]);
    expect((await ask('alice', ['bob', 'carol'])).status).toBe(201);
  });

  it('somebody who may edit asks the owner, and of the others only those the tile names to them already', async () => {
    await give('bob', 'edit');
    await give('carol');
    await give('dave');
    expect((await whom('bob')).body).toEqual({ people: [{ id: 'alice', name: 'Alice', owner: true }], knows: false });
    // The switch alone names nobody: each says yes for themselves.
    expect((await share('rides', { people: true })).status).toBe(200);
    expect((await whom('bob')).body.people).toEqual([{ id: 'alice', name: 'Alice', owner: true }]);
    await names('carol', 'yes');
    await names('dave', 'no');
    const { people, knows } = (await whom('bob')).body;
    expect(knows).toBe(true);
    // By the tile's own id of Carol, never her handle, and nothing of Dave.
    expect(people.map((p) => p.name)).toEqual(['Alice', 'Carol']);
    expect(people[1]!.id).toMatch(/^pp_/);
    for (const id of ['carol', 'dave']) expect(codeOf(await ask('bob', [id])), id).toBe('cannot_ask');
    expect((await ask('bob', ['alice', people[1]!.id])).status).toBe(201);
  });

  it('nobody else asks: not somebody who only looks, not somebody without the tile, no token and no run', async () => {
    await give('bob');
    expect((await whom('bob')).status).toBe(404);
    expect(codeOf(await ask('bob', ['alice']))).toBe('may_not_ask');
    expect((await whom('erin')).status).toBe(404);
    const none = await ask('erin', ['alice']);
    const ghost = await world.api('POST', '/api/asks', { as: 'erin', body: { owner: 'alice', widget: 'ghost', text: 'x', answers: ['a', 'b'], need: 1, until: null, people: ['alice'] } });
    expect([none.status, none.text]).toEqual([404, ghost.text]);
    for (const [method, url] of [['GET', '/api/asks'], ['POST', '/api/asks'], ['GET', '/api/asks/alice/rides/people'], ['PUT', '/api/asks/as_x/answer'], ['GET', '/api/me/ask-stops']] as const) {
      expect((await world.api(method, url, { token: 'alice', ...(method === 'GET' ? {} : { body: {} }) })).status, url).toBeGreaterThanOrEqual(401);
    }
  });

  it('a page’s visitor, and a tile shared with nobody by name, have nobody to ask or be asked', async () => {
    await share('rides', { instance: 'edit' });
    expect((await whom('alice')).body.people).toEqual([]);
    // Who may edit as everyone may, asks the owner alone.
    expect((await whom('erin')).body.people).toEqual([{ id: 'alice', name: 'Alice', owner: true }]);
  });
});

describe('who sees what', () => {
  it('names for the asker and the owner; numbers for the others who were asked; nothing for who was not', async () => {
    await give('bob');
    await give('carol');
    await give('dave');
    const id = await asked('alice', ['bob', 'carol'], { need: 0 });
    await answer('carol', id, 1);
    const mine = (await seen('alice', id))!;
    expect(mine).toMatchObject({ ref: 'rides', title: 'Rides', byMe: true, asked: 2, counts: [0, 1], ending: null, gone: 0 });
    expect(mine.people).toEqual([{ id: 'bob', name: 'Bob', answer: null }, { id: 'carol', name: 'Carol', answer: 1 }]);
    const theirs = await world.api<AsksResponse>('GET', '/api/asks', { as: 'bob' });
    expect(theirs.body.asks).toMatchObject([{ id, ref: '@alice/rides', asker: 'Alice', owner: 'Alice', byMe: false, byOwner: true, asked: 2, counts: [0, 1], mine: { answer: null } }]);
    expect(theirs.text).not.toContain('Carol');
    expect(theirs.text).not.toContain('people');
    expect(await asks('dave')).toEqual([]);
    expect((await answer('dave', id, 0)).status).toBe(404);
    // Nobody but the asker and the owner presses the asker's buttons.
    for (const [method, url] of [['POST', `/api/asks/${id}/again`], ['POST', `/api/asks/${id}/close`], ['DELETE', `/api/asks/${id}`]] as const) {
      for (const as of ['bob', 'dave']) expect((await world.api(method, url, { as })).status, `${as} ${url}`).toBe(404);
    }
  });

  it('a question of an editor: the owner sees the names, those asked see each other only where both said yes to it', async () => {
    await give('bob', 'edit');
    for (const person of ['carol', 'dave']) await give(person);
    await share('rides', { people: true });
    await names('carol', 'yes');
    await names('dave', 'yes');
    const ids = (await whom('bob')).body.people.map((p) => p.id);
    const id = await asked('bob', ids, { need: 0 });
    await answer('carol', id, 0);
    expect((await seen('alice', id))!.people!.map((p) => p.id)).toEqual(['alice', 'carol', 'dave']);
    expect((await seen('alice', id))!.mine).toEqual({ answer: null });
    // The asker has them by the tile's ids.
    const asker = await world.api<AsksResponse>('GET', '/api/asks', { as: 'bob' });
    expect(asker.body.asks[0]!.people!.map((p) => p.name)).toEqual(['Alice', 'Carol', 'Dave']);
    expect(asker.text).not.toMatch(/"(carol|dave)"/);
    expect((await seen('dave', id))!.named).toEqual([{ id: expect.stringMatching(/^pp_/) as string, name: 'Carol', answer: 0 }]);
    // Carol says no to her name in this tile: the others see numbers, and the asker, who had her name from
    // the tile, has her no more; the owner, whose person she is, is told so without a name.
    await names('carol', 'no');
    expect(await seen('dave', id)).toMatchObject({ asked: 2, counts: [0, 0], named: [] });
    expect((await seen('bob', id))!.people!.map((p) => p.name)).toEqual(['Alice', 'Dave']);
    expect((await seen('bob', id))!.gone).toBe(1);
    expect(await asks('carol')).toEqual([]);
  });

  it('a waiting entry of the bell for each who was asked, gone with their answer; the tile named in their language', async () => {
    await give('bob');
    const id = await asked('alice', ['bob']);
    await world.api('PUT', '/api/me', { as: 'bob', body: { language: 'de' } });
    const [entry] = await notices('bob', 'ask');
    expect(entry).toMatchObject({ group: 'waiting', key: `ask:${id}:1`, dismissable: false, ask: { id, text: 'Who can drive on Thursday?' }, tile: { widget: '@alice/rides', title: 'Fahrten' } });
    expect(await notices('alice', 'ask')).toEqual([]);
    await answer('bob', id, 1);
    expect(await notices('bob', 'ask')).toEqual([]);
  });
});

describe('answering and settling', () => {
  beforeEach(async () => {
    for (const person of ['bob', 'carol', 'dave']) await give(person);
  });

  it('one press, changed until it is settled; settled, it goes for those who had not answered', async () => {
    const id = await asked('alice', ['bob', 'carol', 'dave'], { answers: ['I can', 'Not me', 'Maybe'] });
    await answer('bob', id, 1);
    expect((await answer('bob', id, 2)).body).toMatchObject({ counts: [0, 0, 1], mine: { answer: 2 } });
    expect((await answer('bob', id, 3)).status).toBe(400);
    expect((await answer('bob', id, 0)).body).toMatchObject({ ending: 'settled', counts: [1, 0, 0], mine: { answer: 0 } });
    expect(codeOf(await answer('bob', id, 1))).toBe('ask_ended');
    expect(codeOf(await answer('carol', id, 0))).toBe('ask_ended');
    expect(await asks('carol')).toEqual([]);
    expect(await notices('carol', 'ask')).toEqual([]);
    expect((await asks('bob')).map((one) => one.id)).toEqual([id]);
  });

  it('two people say yes at the same moment and one is needed: one is first, the other hears that it is settled', async () => {
    const id = await asked('alice', ['bob', 'carol'], { change: { list: 'days', id: 'thu', set: { who: '$name' } } });
    const both = await Promise.all([answer('bob', id, 0), answer('carol', id, 0)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await settled();
    expect(phone).toHaveLength(1);
    const winner = both[0]!.status === 200 ? 'Bob' : 'Carol';
    expect((await data()).data).toEqual({ ...RIDES, days: [{ id: 'thu', name: 'Thursday', who: winner }, RIDES.days[1]] });
    expect((await seen('alice', id))!.counts).toEqual([1, 0]);
  });

  it('settles after so many yes, or once everyone has answered', async () => {
    const two = await asked('alice', ['bob', 'carol', 'dave'], { need: 2 });
    await answer('bob', two, 0);
    expect((await seen('alice', two))!.ending).toBeNull();
    await answer('carol', two, 0);
    expect((await seen('alice', two))!.ending).toBe('settled');
    const all = await asked('alice', ['bob', 'carol'], { need: 0 });
    await answer('bob', all, 0);
    await answer('carol', all, 1);
    expect((await seen('alice', all))!.ending).toBe('settled');
    await settled();
    expect(phone.map((m) => m.text)).toEqual(['Enough: 2 said yes, 1 has not answered. “Who can drive on Thursday?”', 'Everyone has answered: 1 said yes, 1 said no. “Who can drive on Thursday?”']);
    expect(codeOf(await ask('alice', ['bob'], { need: 2 }))).toBe('ask_need');
  });

  it('tells the asker once, when it is settled, when nobody is left to wait for, or when its time is up', async () => {
    const yes = await asked('alice', ['bob', 'carol']);
    await answer('bob', yes, 1);
    await settled();
    expect(phone).toEqual([]);
    await answer('carol', yes, 0);
    await settled();
    expect(phone).toEqual([{ user: idFor('alice'), telegram: 'Tile "Rides": Carol said yes: Who can drive on Thursday?', title: 'Rides', text: 'Carol said yes: Who can drive on Thursday?', widget: 'rides' }]);

    const no = await asked('alice', ['bob']);
    await answer('bob', no, 1);
    await settled();
    expect(phone[1]!.text).toBe('Nobody yet: 1 said no. “Who can drive on Thursday?”');
    expect((await seen('alice', no))!.ending).toBe('short');

    const timed = await asked('alice', ['bob', 'carol', 'dave'], { until: new Date(now() + 2 * DAY).toISOString() });
    await answer('bob', timed, 1);
    await answer('dave', timed, 1);
    skew = 2 * DAY + 1000;
    // An answer that comes after its time does not count, also before the timer looked.
    expect(codeOf(await answer('carol', timed, 0))).toBe('ask_ended');
    server().asks.tick();
    await settled();
    expect(phone[2]!.text).toBe('Nobody yet: 2 said no, 1 has not answered. “Who can drive on Thursday?”');
    expect(phone).toHaveLength(3);
    expect((await notices('alice', 'ask-ended')).map((n) => [n.group, n.key])).toEqual([timed, no, yes].map((id) => ['new', `ask-ended:${id}`]));
    expect(await notices('carol', 'ask')).toEqual([]);
  });

  it('without a time it ends after 14 days; closed or deleted it tells nobody', async () => {
    const id = await asked('alice', ['bob']);
    const closed = await asked('alice', ['bob']);
    const deleted = await asked('alice', ['bob']);
    expect((await world.api<Ask>('POST', `/api/asks/${closed}/close`, { as: 'alice' })).body.ending).toBe('closed');
    expect((await world.api('DELETE', `/api/asks/${deleted}`, { as: 'alice' })).status).toBe(200);
    expect((await asks('bob')).map((one) => one.id)).toEqual([id]);
    skew = 14 * DAY - 60_000;
    server().asks.tick();
    expect((await seen('alice', id))!.ending).toBeNull();
    skew = 14 * DAY + 1000;
    server().asks.tick();
    await settled();
    expect((await seen('alice', id))!.ending).toBe('time');
    expect(phone.map((m) => m.text)).toEqual(['Nobody yet: 1 has not answered. “Who can drive on Thursday?”']);
    // Kept for 30 days after its end, then gone with its answers.
    skew = 44 * DAY;
    server().asks.tick();
    expect(await seen('alice', id)).toBeDefined();
    skew = 44 * DAY + 5000;
    server().asks.tick();
    expect(await asks('alice')).toEqual([]);
    expect(server().db.prepare('SELECT (SELECT COUNT(*) FROM ask_people) + (SELECT COUNT(*) FROM ask_sent) AS n').get()).toEqual({ n: 0 });
  });

  it('asked again, those who have not answered get a new entry, and the others nothing', async () => {
    const id = await asked('alice', ['bob', 'carol'], { need: 0 });
    await answer('bob', id, 0);
    expect((await world.api('POST', `/api/asks/${id}/again`, { as: 'alice' })).status).toBe(200);
    expect((await notices('carol', 'ask'))[0]!.key).toBe(`ask:${id}:2`);
    expect(await notices('bob', 'ask')).toEqual([]);
    await world.api('POST', `/api/asks/${id}/close`, { as: 'alice' });
    expect(codeOf(await world.api('POST', `/api/asks/${id}/again`, { as: 'alice' }))).toBe('ask_ended');
  });

  it('tells the pages of everyone it concerns, and nobody else', async () => {
    const events = new Map<string, HubEvent['event'][]>();
    for (const person of ['alice', 'bob', 'carol', 'dave']) {
      events.set(person, []);
      world.hub.context.bus.subscribe(idFor(person), (event) => events.get(person)!.push(event.event));
    }
    const id = await asked('alice', ['bob', 'carol'], { need: 2 });
    expect(events.get('bob')).toEqual(['asks', 'notices']);
    await answer('bob', id, 1);
    // That Bob answered changes Carol's numbers, not what waits for her.
    expect(events.get('carol')).toEqual(['asks', 'notices', 'asks']);
    expect(events.get('alice')).toEqual(['asks', 'asks']);
    expect(events.get('dave')).toEqual([]);
  });
});

describe('the first yes entered in the tile', () => {
  const change = { list: 'days', id: 'thu', set: { who: '$name' } };
  beforeEach(async () => {
    for (const person of ['bob', 'carol']) await give(person, person === 'bob' ? 'edit' : 'view');
  });

  it('is the asker’s own change, said before the press and undone like any other', async () => {
    const id = await asked('alice', ['bob', 'carol'], { change });
    expect((await seen('carol', id))!.change).toEqual({ list: 'days', id: 'thu', item: 'Thursday', values: [['who', '$name']] });
    await answer('carol', id, 0);
    await settled();
    expect((await seen('alice', id))!.entered).toBe('made');
    const { data: after, by } = await data();
    expect(after).toEqual({ ...RIDES, days: [{ id: 'thu', name: 'Thursday', who: 'Carol' }, RIDES.days[1]] });
    expect(by).toEqual({ id: 'alice', name: 'Alice' });
    expect(phone[0]!.text).toBe('Carol said yes: Who can drive on Thursday? Entered in the tile.');
    const contents = async () => (await world.api<EarlierContentsResponse>('GET', '/api/widgets/rides/contents', { as: 'alice' })).body;
    const { earlier, updatedAt } = await contents();
    expect(earlier[0]!.change.changes).toMatchObject({ lists: [{ list: 'days', changed: { count: 1, names: ['Thursday'] } }] });
    expect((await world.api('POST', `/api/widgets/rides/contents/${earlier[0]!.id}/restore`, { as: 'alice', body: { base: updatedAt } })).status).toBe(200);
    expect((await data()).data).toEqual(RIDES);
  });

  it('stays with the question when somebody filled the place meanwhile, and what else changed does not matter', async () => {
    const id = await asked('alice', ['carol'], { change });
    await write('bob', { ...RIDES, other: 2, days: [{ ...RIDES.days[0], who: 'Bob' }, RIDES.days[1]] });
    await answer('carol', id, 0);
    await settled();
    expect((await seen('alice', id))!.entered).toBe('changed');
    expect((await data()).data).toMatchObject({ days: [{ who: 'Bob' }, {}] });
    expect(phone[0]!.text).toBe('Carol said yes: Who can drive on Thursday? Not entered: the place in the tile was changed meanwhile.');

    await write('alice', RIDES);
    const again = await asked('alice', ['carol'], { change });
    await write('bob', { ...RIDES, other: 3 });
    await answer('carol', again, 0);
    await settled();
    expect((await seen('alice', again))!.entered).toBe('made');
    expect((await data()).data).toMatchObject({ other: 3, days: [{ who: 'Carol' }, {}] });
  });

  it('with the asker’s right at that moment: an editor who may only look by then enters nothing', async () => {
    const id = await asked('bob', ['alice'], { change });
    await give('bob', 'view');
    expect((await answer('alice', id, 0)).status).toBe(200);
    await settled();
    expect((await seen('bob', id))!.entered).toBe('no_right');
    expect((await data()).data).toEqual(RIDES);
    expect(phone).toMatchObject([{ user: idFor('bob'), title: 'Rides of Alice', text: 'Alice said yes: Who can drive on Thursday? Not entered: you may no longer change the tile.' }]);
  });

  it('the place gone, a place that is not there, and a change that is none', async () => {
    const id = await asked('alice', ['carol'], { change });
    await write('alice', { days: [] });
    await answer('carol', id, 0);
    await settled();
    expect((await seen('alice', id))!.entered).toBe('gone');
    expect(codeOf(await ask('alice', ['carol'], { change }))).toBe('ask_place');
    await write('alice', RIDES);
    for (const wrong of [{ list: 'days' }, { list: '__proto__', id: 'thu', set: { who: 'x' } }, { list: 'days', id: 'thu', set: { who: '$somebody' } }, { ...change, run: 'rm' }, 'text']) {
      expect(codeOf(await ask('alice', ['carol'], { change: wrong })), JSON.stringify(wrong)).toBe('ask_change');
    }
  });

  it('by the tile’s own id only where it knows its people, and never a name it was not given', async () => {
    const byId = { list: 'days', id: 'thu', set: { who: '$person' } };
    expect(codeOf(await ask('alice', ['carol'], { change: byId }))).toBe('ask_change');
    await share('rides', { people: true });
    const unnamed = await asked('alice', ['carol', 'bob'], { change });
    await answer('carol', unnamed, 0);
    await settled();
    expect((await seen('alice', unnamed))!.entered).toBe('unnamed');
    expect((await data()).data).toEqual(RIDES);
    await names('carol', 'yes');
    const id = await asked('alice', ['carol'], { change: byId });
    await answer('carol', id, 0);
    await settled();
    const { people } = (await world.api<PeopleState>('GET', '/api/people/alice/rides', { as: 'alice' })).body;
    expect((await data()).data).toMatchObject({ days: [{ who: people.find((p) => p.name === 'Carol')!.id }, {}] });
  });

  it('is entered after a restart that came in between', async () => {
    const id = await asked('alice', ['carol'], { change });
    server().db.prepare("UPDATE ask_people SET answer = 0, answered_at = '2026-01-01T00:00:00.000Z' WHERE ask_id = ?").run(id);
    server().db.prepare("UPDATE asks SET ending = 'settled', ended_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    server().asks.tick();
    server().asks.tick();
    await settled();
    expect((await seen('alice', id))!.entered).toBe('made');
    expect(phone).toHaveLength(1);
  });
});

describe('a right taken away', () => {
  it('a person taken off the list between the question and the answer: they see nothing, answer nothing, and are named no more', async () => {
    const family = await list('Family', 'bob', 'carol');
    await share('rides', { lists: [{ id: family, access: 'view' }] });
    const id = await asked('alice', ['bob', 'carol'], { need: 0 });
    await answer('bob', id, 0);
    await world.api('DELETE', `/api/lists/${family}/members/bob`, { as: 'alice' });
    expect(await asks('bob')).toEqual([]);
    expect((await answer('bob', id, 1)).status).toBe(404);
    expect(await seen('alice', id)).toMatchObject({ asked: 1, counts: [0, 0], people: [{ id: 'carol' }], gone: 1 });
    // The last one who has not answered goes too: there is nobody left to wait for.
    await world.api('PUT', `/api/shares/rides/people/dave`, { as: 'alice', body: { access: 'view' } });
    await world.api('DELETE', `/api/lists/${family}/members/carol`, { as: 'alice' });
    await settled();
    expect(await seen('alice', id)).toMatchObject({ ending: 'short', asked: 0, gone: 2 });
    expect(phone.map((m) => m.text)).toEqual(['Time is up: 2 cannot be asked. “Who can drive on Thursday?”']);
  });

  it('the question goes with the tile’s last share, with the tile, and when its asker loses the tile', async () => {
    await give('bob', 'edit');
    await give('carol');
    const count = () => (server().db.prepare('SELECT COUNT(*) AS n FROM asks').get() as { n: number }).n;
    await asked('bob', ['alice']);
    expect(await notices('alice', 'ask')).toHaveLength(1);
    await take('bob');
    expect(count()).toBe(0);
    expect(await notices('alice', 'ask')).toEqual([]);
    await asked('alice', ['carol']);
    await take('carol');
    expect(count()).toBe(0);
    await give('carol');
    const id = await asked('alice', ['carol']);
    await publish({ plain: PLAIN });
    expect(count()).toBe(0);
    expect((await answer('carol', id, 0)).status).toBe(404);
    expect(phone).toEqual([]);
  });

  it('an editor who may only look by then asks no more, and nobody once more', async () => {
    await give('bob', 'edit');
    const id = await asked('bob', ['alice']);
    await give('bob', 'view');
    expect(codeOf(await ask('bob', ['alice']))).toBe('may_not_ask');
    expect(codeOf(await world.api('POST', `/api/asks/${id}/again`, { as: 'bob' }))).toBe('may_not_ask');
  });

  it('what a suspended owner shares asks nobody, and is there again once that is lifted', async () => {
    await give('bob');
    const id = await asked('alice', ['bob']);
    server().accounts.setSuspended(idFor('alice'), true);
    expect(await asks('bob')).toEqual([]);
    expect((await answer('bob', id, 0)).status).toBe(404);
    server().accounts.setSuspended(idFor('alice'), false);
    expect((await asks('bob')).map((one) => one.id)).toEqual([id]);
  });
});

describe('no more questions', () => {
  beforeEach(async () => {
    for (const person of ['bob', 'carol']) for (const widget of ['rides', 'plain']) await give(person, 'edit', widget);
  });
  const stop = (as: string, id: string, from: 'tile' | 'person') => world.api('POST', `/api/asks/${id}/stop`, { as, body: { from } });
  const other = (as: string, people: string[]) => ask(as, people, { widget: 'plain' });

  it('from this tile: whoever asks is told that this person cannot be asked, as of anybody they cannot ask', async () => {
    const id = await asked('alice', ['bob', 'carol'], { need: 0 });
    expect((await stop('bob', id, 'tile')).status).toBe(200);
    expect(await asks('bob')).toEqual([]);
    expect(await seen('alice', id)).toMatchObject({ asked: 1, gone: 1 });
    expect((await whom('alice')).body.people).toEqual([{ id: 'bob', name: 'Bob', not: 'no' }, { id: 'carol', name: 'Carol' }]);
    const refused = await ask('alice', ['bob']);
    expect([refused.status, refused.text]).toEqual([409, (await ask('alice', ['dave'])).text]);
    expect((await other('alice', ['bob'])).status).toBe(201);
    // Taken back in the settings.
    const { stops } = (await world.api<AskStopsResponse>('GET', '/api/me/ask-stops', { as: 'bob' })).body;
    expect(stops).toMatchObject([{ tile: { title: 'Rides', owner: 'Alice' } }]);
    expect((await world.api('DELETE', `/api/me/ask-stops/${stops[0]!.id}`, { as: 'carol' })).status).toBe(404);
    expect((await world.api<AskStopsResponse>('DELETE', `/api/me/ask-stops/${stops[0]!.id}`, { as: 'bob' })).body.stops).toEqual([]);
    expect((await ask('alice', ['bob'])).status).toBe(201);
  });

  it('from this person: about every tile, and others still ask', async () => {
    const id = await asked('bob', ['alice']);
    await stop('alice', id, 'person');
    expect((await seen('bob', id))!.ending).toBe('short');
    for (const res of [await ask('bob', ['alice']), await other('bob', ['alice'])]) expect(codeOf(res)).toBe('cannot_ask');
    expect((await ask('carol', ['alice'])).status).toBe(201);
    expect((await stop('erin', id, 'person')).status).toBe(404);
  });

  it('goes with the tile, so that a later one of its name does not inherit it', async () => {
    await stop('bob', await asked('alice', ['bob', 'carol']), 'tile');
    await publish({ plain: PLAIN });
    await publish();
    await give('bob');
    expect((await whom('alice')).body.people).toEqual([{ id: 'bob', name: 'Bob' }]);
  });
});

describe('the limits', () => {
  beforeEach(async () => {
    for (const person of ['bob', 'carol', 'dave']) await give(person);
  });

  it('a text of 160 characters, two to five different answers of 40, and no address in either', async () => {
    const ok = async (more: Record<string, unknown>) => {
      const res = await ask('alice', ['bob'], more);
      return res.status === 201 ? 'ok' : codeOf(res);
    };
    expect(await ok({ text: 'ä'.repeat(160) })).toBe('ok');
    expect(await ok({ text: 'ä'.repeat(161) })).toBe('ask_text');
    expect(await ok({ text: ' \u202e\n ' })).toBe('ask_text');
    expect(await ok({ answers: ['a', 'b', 'c', 'd', 'e'] })).toBe('ok');
    for (const answers of [['a'], ['a', 'b', 'c', 'd', 'e', 'f'], ['a', 'A'], ['a', ''], ['a', 'b'.repeat(41)]]) expect(await ok({ answers }), answers.join()).toBe('ask_answers');
    for (const text of ['Look at evil.example', 'See https://x', 'Ask @someone', 'Mail a@b.example', 'Try /start']) expect(await ok({ text }), text).toBe('ask_link');
    expect(await ok({ answers: ['Yes', 'www.evil.example'] })).toBe('ask_link');
    for (const until of [new Date(now() - 1000).toISOString(), new Date(now() + 91 * DAY).toISOString(), 'tomorrow']) expect(await ok({ until }), until).toBe('ask_until');
    expect(await ok({ people: [] })).toBe('nobody_asked');
    // Kept as one line of what can be read.
    const id = await asked('alice', ['bob'], { text: '  Who\n can\u200b   drive? ' });
    expect((await seen('bob', id))!.text).toBe('Who can drive?');
  });

  it('10 open questions per tile, 20 sent a day, 10 a day to one person, asking again once a day and counted', async () => {
    const people = ['bob', 'carol', 'dave'];
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) ids.push(await asked('alice', [people[i % 2]!]));
    expect(codeOf(await ask('alice', ['bob']))).toBe('too_many_open');
    for (const id of ids) await world.api('DELETE', `/api/asks/${id}`, { as: 'alice' });
    // Deleting gives nothing back: five more to Bob, and he was asked ten times today.
    for (let i = 0; i < 4; i++) await asked('alice', ['bob']);
    const last = await asked('alice', ['bob', 'dave']);
    expect((await whom('alice')).body.people).toMatchObject([{ id: 'bob', not: 'today' }, { id: 'carol' }, { id: 'dave' }]);
    expect(codeOf(await ask('alice', ['bob']))).toBe('asked_enough');
    expect((await world.api('POST', `/api/asks/${last}/again`, { as: 'alice' })).status).toBe(200);
    expect(codeOf(await world.api('POST', `/api/asks/${last}/again`, { as: 'alice' }))).toBe('asked_again');
    expect((await notices('bob', 'ask')).find((n) => n.key.startsWith(`ask:${last}`))!.key).toBe(`ask:${last}:1`);
    for (let i = 0; i < 4; i++) await asked('alice', ['carol']);
    expect(codeOf(await ask('alice', ['carol']))).toBe('too_many_asks');
    skew = DAY + 1000;
    expect((await ask('alice', ['bob', 'carol'])).status).toBe(201);
  });
});

describe('an account that is deleted', () => {
  it('takes its questions, its answers and what it stopped with it, and its name is in no byte of the file', async () => {
    const name = 'Zacharias Quillfeather';
    world.addUser('zach', name);
    for (const person of ['bob', 'zach']) await give(person, 'edit');
    const theirs = await asked('alice', ['bob', 'zach'], { need: 0 });
    await answer('zach', theirs, 0);
    await answer('bob', theirs, 0);
    const open = await asked('alice', ['zach', 'bob'], { need: 0 });
    await answer('bob', open, 1);
    const own = await asked('zach', ['alice'], { text: 'Quillfeather wants to know' });
    await world.api('POST', `/api/asks/${own}/stop`, { as: 'alice', body: { from: 'person' } });
    await settled();
    const { db } = server();
    expect(await runDeleteAccount(['zach'], world.hub.config, { out: () => {}, err: () => {}, in: () => 'zach\n' }, { waitMs: 5_000, pollMs: 20 })).toBe(0);
    await server().deletions.settled();
    expect((await asks('alice')).map((one) => one.id).sort()).toEqual([theirs, open].sort());
    // Nobody is left who has not answered: the question ended, and its asker heard of it.
    expect(await seen('alice', open)).toMatchObject({ ending: 'settled', asked: 1, gone: 1, people: [{ id: 'bob' }] });
    for (const table of ['asks', 'ask_people', 'ask_sent', 'ask_tile_stops', 'ask_person_stops', 'ask_prepared', 'ask_prepared_people']) expect(JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()), table).not.toContain('zach');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const file = path.join(world.dataDir, 'hub.sqlite');
    for (const one of [file, `${file}-wal`].filter((p) => fs.existsSync(p))) {
      const bytes = fs.readFileSync(one).toString('latin1');
      expect(bytes).not.toContain('Quillfeather');
    }
    new Database(file, { readOnly: true }).close();
  });
});
