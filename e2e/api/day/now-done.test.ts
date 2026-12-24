// Finishing a line of Today (now-done.ts): what a press writes comes from the tile's stored line alone,
// reaches nothing but that tile's data, and is the person's own change with the right they have then;
// a line whose matter is done is gone without the tile's page; "Undo" takes back only what it changed;
// "Tomorrow" ends at the person's midnight and is not offered where the line would be missed.

import { afterEach, beforeEach, describe, expect, it,  } from 'vitest';
import { boardFiles } from '../support/board.ts';
import type { BoardResponse, NowDoneResponse, NowLine, NowRead } from '../support/types.ts';
import { createWorld, type World } from '../support/world.ts';

const HOUR = 3600_000;
const START = Date.parse('2026-12-22T09:00:00Z');
let world: World;
let clock: number;

const at = (ms: number) => new Date(ms).toISOString();
const tile = (widget: string, x: number) => ({ widget, x, y: 0, w: 4, h: 3 });
const upload = async (handle: string, pinned: unknown[] = [tile('todo', 0)]) => {
  for (const kind of ['published', 'draft']) {
    const body = { commit: 'abc1234', files: boardFiles({ 'board.json': JSON.stringify({ version: 1, title: handle, pinned }) }) };
    expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body })).status).toBe(200);
  }
};
beforeEach(async () => {
  clock = START;
  world = await createWorld({ at: clock });
  for (const handle of ['alice', 'bob', 'carol']) await world.addUser(handle);
  await upload('alice');
  for (const handle of ['bob', 'carol']) await upload(handle, [tile('todo', 0), tile('@alice/todo', 4)]);
  await store({ items: [{ id: 'rent', text: 'Pay the rent', done: false }, { id: 'ben', text: 'Ring Ben', done: false }] });
});
afterEach(() => world.close());

const store = async (data: unknown, as = 'alice') => expect((await world.api('PUT', '/api/data/todo', { as, body: data })).status).toBe(200);
const data = async (as = 'alice') => (await world.api('GET', '/api/data/todo', { as })).body.data as { items: Record<string, unknown>[] };
const share = async (access: 'view' | 'edit' | false) => expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: access } })).status).toBe(200);
const tickOf = (id: string) => ({ list: 'items', id, set: { done: true } });
const RENT = { text: 'Due today: Pay the rent', until: at(START + 40 * HOUR), done: tickOf('rent') };
const say = async (lines: unknown[], as = 'alice', widget = 'todo') => {
  const res = await world.api('PUT', '/api/now-lines', { as, body: { widget, lines } });
  expect(res.status, res.text).toBe(200);
};
const lines = async (as = 'alice') => (await world.api<BoardResponse>('GET', '/api/board', { as })).body.nowLines;
const line = async (as = 'alice', text = RENT.text): Promise<NowLine | undefined> => (await lines(as)).find((one) => one.text === text);
const done = (as = 'alice', widget = 'todo', text = RENT.text, more: Record<string, unknown> = {}) =>
  world.api<NowDoneResponse>('POST', '/api/now-lines/done', { as, body: { widget, text, ...more } });
const undo = (id: string | null, as = 'alice') => world.api('POST', '/api/now-lines/undo', { as, body: { undo: id } });
const later = (as = 'alice', widget = 'todo', text = RENT.text) => world.api<{ until: string }>('POST', '/api/now-lines/later', { as, body: { widget, text } });
const code = (res: { body: any }) => res.body.error?.code as string | undefined;

describe('what a line may say about how it is done', () => {
  it('nothing but one change to its own data, from its page and from its script', async () => {
    const ways: unknown[] = [
      'items', () => 1, { list: 'items', id: 'rent', set: { done: true }, widget: 'notes' }, { list: '__proto__', id: 'rent', set: { done: true } },
      { list: 'items', id: 'rent', set: { constructor: true } }, { list: 'items', id: 'rent', set: { done: { deep: 1 } } }, { list: 'items', id: 'rent', set: { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1 } },
      // Nobody could tell when it is done, and a word that is not for a line.
      { list: 'items', id: 'rent', set: { at: '$today' } }, { list: 'items', id: 'rent', set: { done: true, by: '$name' } },
    ].filter((way) => typeof way !== 'function');
    for (const way of ways) {
      const body = [{ ...RENT, done: way }];
      const page = await world.api('PUT', '/api/now-lines', { as: 'alice', body: { widget: 'todo', lines: body } });
      expect([page.status, code(page)], JSON.stringify(way)).toEqual([400, 'invalid_lines']);
      expect(page.body.error.message).toMatch(/^line 1: done /);
      expect((await world.api('PUT', '/api/tile-lines/todo', { token: 'alice', body: { lines: body } })).status).toBe(400);
    }
    expect(await lines()).toEqual([]);
  });

  it('and a line without it looks and works as before', async () => {
    await say([{ text: 'Rain from 15:00', until: at(START + 5 * HOUR) }]);
    expect(await lines()).toEqual([{ widget: 'todo', text: 'Rain from 15:00', until: at(START + 5 * HOUR) }]);
    expect(code(await done('alice', 'todo', 'Rain from 15:00'))).toBe('line_changed');
  });
});

describe('done', () => {
  it('makes the change the tile stored, never one from the request, and the line is gone though the tile did not run', async () => {
    await say([RENT]);
    expect(await line()).toMatchObject({ tick: 'open' });
    clock = await world.pass(10 * 60_000);
    const res = await done('alice', 'todo', RENT.text, { done: tickOf('ben'), list: 'items', id: 'ben', set: { text: 'x' } });
    expect(res.status).toBe(200);
    expect((await data()).items).toEqual([{ id: 'rent', text: 'Pay the rent', done: true }, { id: 'ben', text: 'Ring Ben', done: false }]);
    expect(await line()).toMatchObject({ tick: 'made' });
    expect((await world.api<NowRead>('GET', '/api/now', { as: 'alice' })).body.lines).toEqual([]);
    // It is the person's change, kept as any.
    const kept = (await world.api('GET', '/api/widgets/todo/contents', { as: 'alice' })).body.earlier[0].change;
    expect(kept.changes.lists).toEqual([{ list: 'items', ticked: { count: 1, names: ['Pay the rent'] } }]);
    expect(code(await done())).toBe('line_changed');
  });

  it('is undone by exactly the values it changed; not twice, not by somebody else, not after its time, nor once others changed them', async () => {
    await share('edit');
    await say([RENT]);
    const { undo: id } = (await done()).body;
    expect(code(await undo(id, 'bob'))).toBe('line_not_kept');
    // Meanwhile Bob renames it and adds another.
    const now = await data();
    expect((await world.api('PUT', '/api/shared/alice/todo/data', { as: 'bob', body: { items: [{ ...now.items[0], text: 'Rent, by transfer' }, now.items[1], { id: 'new', text: 'Bread' }] } })).status).toBe(200);
    expect((await undo(id)).status).toBe(200);
    expect((await data()).items).toEqual([{ id: 'rent', text: 'Rent, by transfer', done: false }, { id: 'ben', text: 'Ring Ben', done: false }, { id: 'new', text: 'Bread' }]);
    expect(await line()).toMatchObject({ tick: 'open' });
    expect(code(await undo(id))).toBe('line_not_kept');

    const again = (await done()).body.undo;
    await store({ items: [{ id: 'rent', text: 'Pay the rent', done: 'by Sam' }] });
    expect([(await undo(again)).status, code(await undo(again))]).toEqual([409, 'line_changed']);
    await store({ items: [{ id: 'rent', text: 'Pay the rent', done: false }] });
    const last = (await done()).body.undo;
    clock = await world.pass(11 * 60_000);
    expect(code(await undo(last))).toBe('line_not_kept');
    expect((await data()).items[0]).toMatchObject({ done: true });
  });

  it('has its line back at once when it is undone, at its place, though the tile’s page took it away meanwhile', async () => {
    const bread = { text: 'Bread', until: at(START + 5 * HOUR) };
    const [a, b, c] = ['A', 'B', 'C'].map((text) => ({ text, until: at(START + 6 * HOUR) }));
    const texts = async () => (await lines()).map((one) => one.text);
    await say([bread, RENT]);
    const first = (await done()).body.undo;
    // The page hears of the change, and says what is left.
    await say([bread]);
    expect((await undo(first)).status).toBe(200);
    expect(await texts()).toEqual(['Bread', RENT.text]);
    expect(await line()).toMatchObject({ tick: 'open', done: RENT.done });
    // It can be pressed again at once; never more lines than a tile may say; one still said is not doubled.
    const second = (await done()).body.undo;
    await say([a, b, c]);
    expect((await undo(second)).status).toBe(200);
    expect(await texts()).toEqual(['A', RENT.text, 'B']);
    const third = (await done()).body.undo;
    expect((await undo(third)).status).toBe(200);
    expect(await texts()).toEqual(['A', RENT.text, 'B']);
  });

  it('says so when the thing is gone, and shows no tick from then on', async () => {
    await say([RENT]);
    await store({ items: [{ id: 'ben', text: 'Ring Ben', done: false }] });
    expect(await line()).not.toHaveProperty('tick');
    const res = await done();
    expect([res.status, code(res)]).toEqual([409, 'line_changed']);
    expect((await data()).items).toHaveLength(1);
  });

  it('is nobody’s but the person’s in the page: no token, no other site, nobody signed out', async () => {
    await say([RENT]);
    const body = { widget: 'todo', text: RENT.text };
    for (const path of ['done', 'later', 'undo']) {
      expect((await world.api('POST', `/api/now-lines/${path}`, { token: 'alice', body })).status, path).toBe(403);
      expect((await world.api('POST', `/api/now-lines/${path}`, { body })).status, path).toBe(401);
      expect((await world.api('POST', `/api/now-lines/${path}`, { as: 'alice', headers: { origin: 'https://evil.example' }, body })).status, path).toBe(403);
    }
    expect((await data()).items[0]).toMatchObject({ done: false });
  });

  it('works for a tile in a folder that was never opened, and fills in the person’s day', async () => {
    const folder = { folder: 'home', groupTitle: 'Home', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('notes', 0), tile('todo', 4)] };
    await upload('alice', [folder]);
    expect((await world.api('PUT', '/api/me', { as: 'alice', body: { timezone: 'Pacific/Auckland' } })).status).toBe(200);
    await store({ chores: [{ id: 'c1', name: 'Bathroom', done: [{ period: '2026-12-14', by: 'sam', at: '2026-12-15' }] }] });
    const turn = { list: 'chores', id: 'c1', add: { done: { period: '2026-12-21', by: 'alex', at: '$today' } }, once: 'period' };
    expect((await world.api('PUT', '/api/tile-lines/todo', { token: 'alice', body: { lines: [{ text: 'Bathroom: Alex', until: at(START + 40 * HOUR), done: turn }] } })).status).toBe(200);
    clock = await world.setClock(Date.parse('2026-12-22T12:00:00Z'));
    expect(await line('alice', 'Bathroom: Alex')).toMatchObject({ tick: 'open', script: true });
    const res = await done('alice', 'todo', 'Bathroom: Alex');
    expect(((await data()) as any).chores[0].done).toEqual([{ period: '2026-12-14', by: 'sam', at: '2026-12-15' }, { period: '2026-12-21', by: 'alex', at: '2026-12-23' }]);
    expect((await undo(res.body.undo)).status).toBe(200);
    expect(((await data()) as any).chores[0].done).toHaveLength(1);
    // Somebody else took the turn: done as well, whoever is named.
    await store({ chores: [{ id: 'c1', name: 'Bathroom', done: [{ period: '2026-12-21', by: 'sam', at: '2026-12-22' }] }] });
    expect(await line('alice', 'Bathroom: Alex')).toMatchObject({ tick: 'made' });
  });
});

describe('a tile of somebody else', () => {
  beforeEach(async () => {
    await store({ items: [{ id: 'rent', text: 'Bob’s own', done: false }] }, 'bob');
    await share('edit');
    await say([RENT], 'bob', '@alice/todo');
  });

  it('writes into its owner’s tile with the right to change it, and never into the person’s own', async () => {
    expect(await line('bob')).toMatchObject({ widget: '@alice/todo', tick: 'open' });
    expect((await done('bob', '@alice/todo')).status).toBe(200);
    expect((await data()).items[0]).toMatchObject({ done: true });
    expect((await data('bob')).items[0]).toMatchObject({ text: 'Bob’s own', done: false });
    // A line of the same words at another tile is another line.
    expect(code(await done('bob', 'todo'))).toBe('line_changed');
    expect(code(await done('carol', '@alice/todo'))).toBe('line_changed');
  });

  it('gives no tick to somebody who may only look, and refuses the press; what is done is gone for them too', async () => {
    await share('view');
    expect(await line('bob')).not.toHaveProperty('tick');
    const res = await done('bob', '@alice/todo');
    expect([res.status, code(res)]).toEqual([403, 'read_only']);
    expect((await data()).items[0]).toMatchObject({ done: false });
    await store({ items: [{ id: 'rent', text: 'Pay the rent', done: true }] });
    expect(await line('bob')).toMatchObject({ tick: 'made' });
  });

  it('a right taken away between the press and its undo writes nothing', async () => {
    const { undo: id } = (await done('bob', '@alice/todo')).body;
    await share('view');
    expect(code(await undo(id, 'bob'))).toBe('read_only');
    await share(false);
    expect(code(await undo(id, 'bob'))).toBe('not_found');
    expect(code(await done('bob', '@alice/todo'))).toBe('line_changed');
    expect((await data()).items[0]).toMatchObject({ done: true });
  });

  it('two people who press at once: both see it done, once, and one of them can undo it', async () => {
    await say([RENT], 'carol', '@alice/todo');
    await say([RENT]);
    clock = await world.pass(10 * 60_000);
    const answers = await Promise.all([done('bob', '@alice/todo'), done('carol', '@alice/todo'), done('alice', 'todo')]);
    // Who saw the line open before the first change was kept has done it too; for one that comes later it is gone.
    for (const res of answers) expect(res.status === 200 || code(res) === 'line_changed', res.text).toBe(true);
    const ids = answers.flatMap((res) => (res.body.undo ? [res.body.undo] : []));
    expect(ids).toHaveLength(1);
    expect((await data()).items[0]).toMatchObject({ done: true });
    expect((await world.api('GET', '/api/widgets/todo/contents', { as: 'alice' })).body.earlier).toHaveLength(1);
    // And whoever comes that late hears that the line is gone, and changes nothing.
    const late = await done('bob', '@alice/todo');
    expect([late.status, code(late)]).toEqual([409, 'line_changed']);
    expect((await world.api('GET', '/api/widgets/todo/contents', { as: 'alice' })).body.earlier).toHaveLength(1);
  });

  it('two people who finish two things of one list at once: both stand', async () => {
    const ben = { ...RENT, text: 'Ring Ben', done: tickOf('ben') };
    await say([ben]);
    const answers = await Promise.all([done('bob', '@alice/todo'), done('alice', 'todo', ben.text)]);
    expect(answers.map((res) => res.status)).toEqual([200, 200]);
    expect((await data()).items.map((item) => item.done)).toEqual([true, true]);
  });

  it('a line its script says can be finished and put off by each person it is shared with, for themselves', async () => {
    const script = { ...RENT, text: 'The rent is due' };
    expect((await world.api('PUT', '/api/tile-lines/todo', { token: 'alice', body: { lines: [script] } })).status).toBe(200);
    expect(await line('bob', script.text)).toMatchObject({ tick: 'open', script: true });
    expect((await later('bob', '@alice/todo', script.text)).status).toBe(200);
    expect(await line('bob', script.text)).toHaveProperty('later');
    expect(await line('carol', script.text)).not.toHaveProperty('later');
    expect(await line('alice', script.text)).not.toHaveProperty('later');
    expect(JSON.stringify([await lines('alice'), await lines('carol')])).not.toContain('bob');
    // The script says it again: it stays off for Bob.
    expect((await world.api('PUT', '/api/tile-lines/todo', { token: 'alice', body: { lines: [{ ...script, until: at(START + 41 * HOUR) }] } })).status).toBe(200);
    expect(await line('bob', script.text)).toHaveProperty('later');
    expect((await done('carol', '@alice/todo', script.text)).status).toBe(200);
    expect(await line('bob', script.text)).toMatchObject({ tick: 'made' });
  });
});

describe('tomorrow', () => {
  const zone = async (timezone: string) => expect((await world.api('PUT', '/api/me', { as: 'alice', body: { timezone } })).status).toBe(200);

  it('hides the line until the person’s midnight, changes nothing in the tile, and holds when the tile says it again', async () => {
    await zone('Europe/Berlin');
    await say([RENT]);
    const midnight = '2026-12-22T23:00:00.000Z';
    expect(await line()).toMatchObject({ tomorrow: midnight });
    const before = await data();
    expect((await later()).body).toEqual({ until: midnight });
    expect(await data()).toEqual(before);
    expect(await line()).toMatchObject({ later: midnight });
    // A run reads it among those the person hid.
    expect((await world.api<NowRead>('GET', '/api/now', { as: 'alice' })).body.lines).toEqual([{ widget: 'todo', text: RENT.text, until: RENT.until, dismissed: true }]);
    await say([{ ...RENT, until: at(START + 39 * HOUR) }]);
    expect(await line()).toMatchObject({ later: midnight });
    clock = await world.setClock(Date.parse(midnight) - 1);
    expect(await line()).toHaveProperty('later');
    clock = await world.setClock(Date.parse(midnight));
    expect(await line()).not.toHaveProperty('later');
    expect(await line()).toMatchObject({ tick: 'open', tomorrow: '2026-12-23T23:00:00.000Z' });
  });

  it('ends at midnight in the nights the clocks change, also where midnight itself is missing', async () => {
    for (const [timezone, now, midnight] of [
      ['Europe/Berlin', '2027-03-27T20:00:00Z', '2027-03-27T23:00:00.000Z'],
      ['Europe/Berlin', '2027-03-28T20:00:00Z', '2027-03-28T22:00:00.000Z'],
      ['Europe/Berlin', '2027-10-31T20:00:00Z', '2027-10-31T23:00:00.000Z'],
      ['America/New_York', '2027-11-07T04:30:00Z', '2027-11-08T05:00:00.000Z'],
      // The clocks of Santiago go from midnight to 1:00.
      ['America/Santiago', '2027-09-05T02:00:00Z', '2027-09-05T04:00:00.000Z'],
    ] as const) {
      clock = await world.setClock(Date.parse(now));
      await world.session('alice');
      await zone(timezone);
      await say([{ ...RENT, until: at(clock + 60 * HOUR) }]);
      expect((await line())?.tomorrow, `${timezone} ${now}`).toBe(midnight);
    }
  });

  it('is not offered on the last day, unless the tile says something else about the same thing then', async () => {
    const [today, tomorrow] = [at(Date.parse('2026-12-22T00:00:00Z')), at(Date.parse('2026-12-23T00:00:00Z'))];
    const last = { ...RENT, from: today, until: tomorrow };
    const next = { text: 'Overdue: Pay the rent', from: tomorrow, until: at(START + 200 * HOUR), done: tickOf('rent') };
    await say([last]);
    expect(await line()).not.toHaveProperty('tomorrow');
    const res = await later();
    expect([res.status, code(res)]).toEqual([409, 'last_day']);
    expect(await line()).not.toHaveProperty('later');
    for (const other of [
      { ...next, done: tickOf('ben') },
      { ...next, from: at(Date.parse(tomorrow) + HOUR) },
      { text: next.text, from: next.from, until: next.until },
    ]) {
      await say([last, other]);
      expect(await line(), JSON.stringify(other)).not.toHaveProperty('tomorrow');
    }
    await say([last, next]);
    expect(await line()).toMatchObject({ tomorrow });
    expect((await later()).status).toBe(200);
    clock = await world.setClock(Date.parse(tomorrow));
    expect((await lines()).map((one) => [one.text, one.later])).toEqual([[next.text, undefined]]);
  });

  it('is offered for a line without a tick as well, and never for one the person does not see', async () => {
    const rain = { text: 'Rain all week', until: at(START + 60 * HOUR) };
    const coming = { text: 'Coming', from: at(START + HOUR), until: at(START + 60 * HOUR) };
    await say([rain, coming]);
    expect((await later('alice', 'todo', rain.text)).status).toBe(200);
    expect(code(await later('alice', 'todo', coming.text))).toBe('line_changed');
    expect(code(await later('alice', 'todo', 'nothing'))).toBe('line_changed');
    expect(code(await later('bob', '@alice/todo', rain.text))).toBe('line_changed');
  });
});
